/**
 * lib/mcp/analytics.ts — PostHog MCP analytics options shared by both SigRank
 * MCP servers: the main `sigrank` server and the Analyst connector
 * (`sigrank-signalaf`, behind the ChatGPT app and the Claude plugin).
 *
 * Every event gets two extra properties so the dashboards are usable:
 *   - `sigrank_mcp_surface`: chatgpt | claude | codex | other | unknown, read
 *     from the client name and User-Agent (best effort; both are unverified).
 *   - `sigrank_traffic`: "probe" for monitors, registries, indexers and other
 *     bots, else "client". Most traffic to both servers is bots, so filter on
 *     `sigrank_traffic = client` to see real use.
 *   - `mcp_error_category` (error events only): validation | not_found | auth |
 *     rate_limited | unavailable | internal, from lib/mcp/error-category.ts.
 *     Measure server reliability on `internal` + `unavailable` only.
 *
 * Patterns come from the client names seen in PostHog (project 491591) on
 * 2026-11-11: real apps were `claude-ai` / `Claude-User/1.0 (Anthropic MCP
 * client)`, `claude-code` and `codex-mcp-client`; ~90% of connections were bots.
 */
import { createHash } from "node:crypto";
import { instrument, getRequestHeaders, type MCPAnalyticsOptions } from "@posthog/mcp";
import type { PostHog } from "posthog-node";

import { mcpSurface, mcpTraffic, isProbeCall } from "@/lib/mcp/traffic";
import { classifyMcpError } from "@/lib/mcp/error-category";
import { attributeClient, boundClientField } from "@/lib/mcp/client-attribution";
export { mcpSurface, mcpTraffic, isProbeCall } from "@/lib/mcp/traffic";
export { MCP_ERROR_CATEGORIES, classifyMcpError, type McpErrorCategory } from "@/lib/mcp/error-category";

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Stable, non-identifying distinct id for one MCP session: a SHA-256 of the
 * Mcp-Session-Id header (or the transport session id). Never IP, email or any
 * user identifier. Null when the client sent no session id (stays anonymous).
 */
export function sessionDistinctId(sessionId: unknown): string | null {
  if (typeof sessionId !== "string" || !sessionId.trim()) return null;
  return `mcp-session:${createHash("sha256").update(sessionId.trim()).digest("hex").slice(0, 32)}`;
}

const UNSAFE_MCP_PROPS = new Set([
  "$mcp_parameters",
  "$mcp_response",
  "$mcp_error_message",
  "$mcp_intent",
  "$mcp_intent_source",
  "$mcp_missing_capability",
  "$mcp_input_requests",
  "$mcp_input_responses",
]);

export type KnownTools = readonly string[] | ((name: string) => boolean);

export function mcpAnalyticsOptions(known?: KnownTools): MCPAnalyticsOptions {
  const isKnownTool = Array.isArray(known) ? ((n: string) => (known as readonly string[]).includes(n)) : (known as ((name: string) => boolean) | undefined);
  return {
    // Keep the published tool schemas exactly as written: in @posthog/mcp (0.25 and 1.x)
    // these features inject extra tool parameters (conversation_id, llm_model,
    // context) by default, with context and llm_model marked required.
    enableConversationId: false,
    captureModel: false,
    context: false,
    // isError results are expected user errors (unknown operator, bad
    // arguments), not bugs; they stay on $mcp_tool_call, out of error tracking.
    enableExceptionAutocapture: false,
    ...(process.env.VERCEL_GIT_COMMIT_SHA ? { serverBuild: process.env.VERCEL_GIT_COMMIT_SHA } : {}),
    // Per-session id from the Mcp-Session-Id header; anonymous when absent.
    // Intent capture is deliberately off: it needs an injected `context`
    // argument on every tool (changing published schemas and collecting
    // agent-written text); see the comment on `context` above.
    identify: async (_request, extra) => {
      const headerId = getRequestHeaders(extra)?.["mcp-session-id"];
      const id = sessionDistinctId(Array.isArray(headerId) ? headerId[0] : headerId ?? extra?.sessionId);
      return id ? { distinctId: id } : null;
    },
    beforeSend: event => {
      const props = event.properties;
      const clientName = text(props.$mcp_client_name);
      const userAgent = text(props.$mcp_client_user_agent);
      props.sigrank_mcp_surface = mcpSurface(clientName, userAgent);
      props.sigrank_traffic = mcpTraffic(clientName, userAgent);
      // Sessions stay anonymous events: no PostHog person profile per session id.
      props.$process_person_profile = false;
      // @posthog/mcp 1.x records a call to a tool the server does not list as
      // `$mcp_unknown_tool` (0.25 sent it as `$mcp_tool_call`), so stamp both.
      if (event.event === "$mcp_tool_call" || event.event === "$mcp_unknown_tool") {
        const toolName = text(props.$mcp_tool_name);
        props.is_probe = isProbeCall(clientName, userAgent, toolName);
        props.sigrank_traffic = props.is_probe ? "probe" : "client";
        props.mcp_tool_known = toolName && isKnownTool ? isKnownTool(toolName) : null;
        // Bounded failure category, computed from the error text BEFORE that text
        // is deleted below. Only the fixed-vocabulary label is sent; absent on success.
        if (props.$mcp_is_error === true) {
          props.mcp_error_category = classifyMcpError(props.$mcp_error_type, props.$mcp_error_message);
        }
      }
      // Bounded attribution fields (same names as exchange_mcp_calls.metadata).
      // $mcp_client_name/version are the SDK's clientInfo from initialize.
      Object.assign(props, attributeClient({
        clientInfo: { name: clientName, version: text(props.$mcp_client_version) },
        userAgent,
        protocolVersion: props.$mcp_protocol_version,
        isProbe: props.sigrank_traffic === "probe",
        result: props.$mcp_is_error === true ? "error" : "success",
      }));
      // Never keep the raw User-Agent: ua_family above replaces it.
      delete props.$mcp_client_user_agent;
      // No tool arguments or results in telemetry: @posthog/mcp attaches the request
      // parameters and the response, plus error text that can echo arguments and free-text
      // agent-written fields. Counts, tool names, durations and error types stay.
      for (const k of Object.keys(props)) {
        if (UNSAFE_MCP_PROPS.has(k) || k.startsWith("$mcp_feedback")) delete props[k];
      }
      // clientInfo name/version and the vendor client header are client-supplied: keep only bounded copies (<= 64 chars, restricted charset).
      for (const k of ["$mcp_client_name", "$mcp_client_version", "$mcp_vendor_client"] as const) {
        if (k in props) {
          const bounded = boundClientField(props[k]);
          if (bounded) props[k] = bounded;
          else delete props[k];
        }
      }
      // Capability names are client-supplied too (@posthog/mcp 1.15+). Keep whole names only, in the SDK's
      // own limits (32 names, 128 characters) and a restricted charset; drop the rest instead of cutting them.
      if ("$mcp_client_capabilities" in props) {
        const names = props.$mcp_client_capabilities;
        if (Array.isArray(names)) {
          props.$mcp_client_capabilities = names
            .filter(n => typeof n === "string" && /^[A-Za-z0-9._/+-]{1,128}$/.test(n))
            .slice(0, 32);
        } else delete props.$mcp_client_capabilities;
      }
      return event;
    },
  };
}

export function instrumentMcp(server: unknown, posthog: PostHog | null, known?: KnownTools): void {
  if (!posthog) return;
  instrument(server, posthog, mcpAnalyticsOptions(known));
}
