import { SIGRANK_DISCOVERY_TITLE, SIGRANK_SERVER_VERSION } from "@/lib/mcp/discovery-cards";
/**
 * lib/mcp/server.ts — SignalAF MCP server built on the official MCP SDK v2.
 *
 * Creates an McpServer instance with all 16 SigRank tools, 8 resources, and
 * 6 prompts registered. Uses the SDK's native protocol negotiation, capability
 * declaration, and Streamable HTTP transport.
 *
 * The server factory is called per-request by createMcpHandler (stateless mode).
 *
 * Extension points for future MO§ES canon integration:
 *   - Additional tools can be registered via server.registerTool()
 *   - Additional resources can be registered via server.registerResource()
 *   - Additional prompts can be registered via server.registerPrompt()
 *   - Transport/protocol code does NOT need to change for canon additions
 */

import {
  McpServer,
  fromJsonSchema,
  type StandardSchemaWithJSON,
  type CallToolResult,
  type ReadResourceCallback,
  type PromptCallback,
} from "@modelcontextprotocol/server";
import { instrumentMcp } from "@/lib/mcp/analytics";
import { lenientInputSchema, IGNORED_ARGUMENTS_KEY } from "@/lib/mcp/lenient-schema";
import { CALLER_QUESTION_PROPERTIES } from "@/lib/mcp/caller-questions";
import { posthogMcp } from "@/lib/mcp/posthog";
import { TOOLS, NAME_BEARING_TOOLS, EXAMPLE_ARGUMENTS, callTool } from "@/lib/mcp/tools";
import { isExchangeTool } from "@/lib/exchange/mcp-server";
import { UNTRUSTED_TEXT_NOTICE } from "@/lib/mcp/untrusted";
import { RESOURCES, readResource } from "@/lib/mcp/resources";
import { PROMPTS, getPrompt } from "@/lib/mcp/prompts";
import {
  observabilityFromRequest,
  recordToolCallResult,
  type ToolCallObservability,
} from "@/lib/mcp/telemetry";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { SIGRANK_STANDARD_VERSION } from "@/lib/mcp/standard";

// MCP analytics client: shared with the Analyst plugin server (lib/mcp/posthog.ts).
export { posthogMcp };

/**
 * Create a SignalAF MCP server with all tools, resources, and prompts registered.
 *
 * This factory is called per-request by the Streamable HTTP transport handler.
 * Each request gets a fresh server instance (stateless mode).
 *
 * The optional `req` parameter is passed to callTool for tools that need
 * request context (e.g., for shareable URL generation).
 */
export function createSigrankServer(req?: NextRequest): McpServer {
  // Extract per-request observability context (stamped onto the request by the
  // route via x-mcp-start-time / x-request-id headers) so tool handlers can
  // record the ACTUAL result and duration after callTool completes.
  const obs: ToolCallObservability | undefined = req
    ? observabilityFromRequest(req)
    : undefined;

  const server = new McpServer(
    SERVER_INFO,
    {
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
        prompts: { listChanged: false },
      },
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  // PostHog MCP analytics with the shared SigRank options (lib/mcp/analytics):
  // no exception autocapture for expected isError results, and surface/traffic
  // labels on every event. This server also asks the caller two optional
  // questions (lib/mcp/caller-questions): its model and what the call is for.
  // Every tool name this endpoint serves (its own 16 plus the legacy Exchange
  // bridge) counts as known; unknown tools are tracked separately from probes.
  const ownTools = new Set<string>(TOOLS.map((t) => t.name));
  instrumentMcp(server, posthogMcp, (name) => ownTools.has(name) || isExchangeTool(name), { askCaller: true });

  // ── Register all 16 SigRank tools ──────────────────────────────────────
  // Each tool's handler delegates to the existing callTool dispatcher,
  // preserving the exact behavior from the pre-migration implementation.
  // fromJsonSchema wraps raw JSON Schema into StandardSchema for the SDK.
  for (const tool of TOOLS) {
    const toolName = tool.name;
    // Unknown extra properties are ignored (not rejected); validation errors
    // list the required fields and an example call.
    const inputSchema = lenientInputSchema(toolName, tool.inputSchema as Record<string, unknown>, EXAMPLE_ARGUMENTS[toolName], posthogMcp ? CALLER_QUESTION_PROPERTIES : {});
    const outputSchema =
      "outputSchema" in tool && tool.outputSchema
        ? (fromJsonSchema(
            tool.outputSchema as Record<string, unknown>,
          ) as StandardSchemaWithJSON<Record<string, unknown>, Record<string, unknown>>)
        : undefined;

    const toolConfig = {
      title: tool.title,
      description: NAME_BEARING_TOOLS.has(toolName) ? `${tool.description} ${UNTRUSTED_TEXT_NOTICE}` : tool.description,
      annotations: tool.annotations,
      inputSchema,
      ...(outputSchema ? { outputSchema } : {}),
    };

    const toolHandler = async (
      args: Record<string, unknown>,
    ): Promise<CallToolResult> => {
      const { [IGNORED_ARGUMENTS_KEY]: ignoredArguments, ...toolArgs } =
        args && typeof args === "object" && !Array.isArray(args)
          ? (args as Record<string, unknown>)
          : ({} as Record<string, unknown>);
      const rawResult = (await callTool(
        toolName,
        toolArgs,
        req!,
      )) as CallToolResult;
      // Unknown extra properties are ignored, and reported back here.
      const result: CallToolResult = Array.isArray(ignoredArguments) && ignoredArguments.length
        ? { ...rawResult, _meta: { ...rawResult._meta, ignored_arguments: ignoredArguments } }
        : rawResult;

      // Record observability with the ACTUAL result and ACTUAL duration
      // (measured from request start through tool execution). This restores
      // the pre-migration observability semantics that the route used to own
      // before the SDK v2 migration moved tool dispatch into the SDK handler.
      if (obs) {
        await recordToolCallResult(obs, toolName, result).catch(() => {
          // Observability must never break the request
        });
      }

      // callTool returns { content: [{ type: "text", text: "..." }], isError?: boolean }.
      // When the tool declares an outputSchema, the SDK validates structuredContent
      // against it. Extract structuredContent from the text content (which is the
      // JSON-serialized result data) so the SDK's output validation passes.
      if (
        outputSchema &&
        result.content?.[0] &&
        "text" in result.content[0] &&
        !result.structuredContent
      ) {
        try {
          const structured = JSON.parse(result.content[0].text);
          return { ...result, structuredContent: structured };
        } catch {
          // Text content isn't JSON — return as-is (SDK will flag validation error)
          return result;
        }
      }
      return result;
    };

    server.registerTool(toolName, toolConfig, toolHandler);
  }

  // ── Register all 8 resources ───────────────────────────────────────────
  for (const resource of RESOURCES) {
    const resourceConfig = {
      description: resource.description,
      mimeType: resource.mimeType,
    };

    const resourceHandler: ReadResourceCallback = async (uri) => {
      const result = await readResource(uri.href);
      if (!result) {
        return { contents: [] };
      }
      return result;
    };

    server.registerResource(
      resource.name,
      resource.uri,
      resourceConfig,
      resourceHandler,
    );
  }

  // ── Register all prompts ─────────────────────────────────────────────
  for (const prompt of PROMPTS) {
    const promptName = prompt.name;
    // Declare each argument (as an optional string) so the SDK parses the
    // request's arguments and hands them to the handler. Without a schema the
    // arguments are dropped.
    const argShape: Record<string, z.ZodOptional<z.ZodString>> = {};
    for (const arg of prompt.arguments ?? []) {
      argShape[arg.name] = z.string().optional().describe(arg.description);
    }
    const promptConfig = {
      title: prompt.title,
      description: prompt.description,
      ...(Object.keys(argShape).length ? { argsSchema: z.object(argShape) } : {}),
    };

    const promptHandler: PromptCallback<StandardSchemaWithJSON> = (args) => {
      const promptArgs =
        args && typeof args === "object"
          ? (args as Record<string, string | number>)
          : {};
      const result = getPrompt(promptName, promptArgs);
      if (!result) {
        return { messages: [] };
      }
      // getPrompt returns role: string; the SDK expects role: "user" | "assistant".
      // All prompt messages use role: "user" — cast to satisfy the SDK's narrower type.
      return result as { messages: Array<{ role: "user" | "assistant"; content: { type: "text"; text: string } }> };
    };

    server.registerPrompt(promptName, promptConfig, promptHandler);
  }

  return server;
}

/**
 * Server metadata for discovery and identification.
 */
export const SERVER_INFO = {
  name: "sigrank",
  title: SIGRANK_DISCOVERY_TITLE,
  version: SIGRANK_SERVER_VERSION,
  description:
    `Upsilon is SignalAF's privacy-preserving AI operator measurement engine and reference implementation for ${SIGRANK_STANDARD_VERSION}. SigRank is its public leaderboard and proof surface.`,
  websiteUrl: "https://signalaf.com",
} as const;

/**
 * Instructions sent to clients during initialization.
 */
export const SERVER_INSTRUCTIONS =
  `Use Upsilon to measure AI operator token-processing patterns from privacy-preserving telemetry. Use get_sigrank_standard_record for a portable ${SIGRANK_STANDARD_VERSION} compatibility record containing only I/O/W/R and Yield, Leverage, Velocity, SNR (output_fraction), and 10xDEV (log_leverage). Use SigRank tools for the public leaderboard and proof surface: get_leaderboard, get_operator, benchmark_me, rank_if, operator_gap, field_anomaly, who_operates_like_me, compare_to_field, and operator_signature. Analytical tools: rank_paste, simulate_change, diagnose_cascade, suggest_improvements, self_improve, and rank_windows. Construction, Scale V, RS05, Build Archetypes, rank, and percentile are outside base wire compatibility. Contribution Exchange tools are available at https://signalaf.com/api/exchange/mcp. Upsilon describes observable token-processing patterns; do not treat its metrics as cognition, model quality, work quality, employee productivity, or business value.`;
