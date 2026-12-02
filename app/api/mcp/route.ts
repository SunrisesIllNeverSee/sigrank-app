/**
 * app/api/mcp/route.ts — SignalAF MCP Streamable HTTP endpoint.
 *
 * Uses the official MCP SDK v2 (createMcpHandler) for protocol negotiation,
 * capability declaration, and Streamable HTTP transport. The SDK handles
 * initialize, ping, tools/list, tools/call, resources/list, resources/read,
 * prompts/list, prompts/get, and JSON-RPC error framing.
 *
 * Transport-level concerns retained in this route:
 *   - Origin validation (allowedOrigin)
 *   - Exchange compatibility bridge (legacy tool dispatch + deprecation metadata)
 *   - Observability (recordMcpCall for initialize/tools_list + Exchange bridge;
 *     SigRank tools/call observability is recorded in lib/mcp/server.ts after
 *     callTool returns, with the actual result and duration)
 *   - Protocol version header validation
 *
 * Protocol negotiation (modern 2026-07-28 + legacy 2025-era) is delegated
 * entirely to createMcpHandler / classifyInboundRequest in the SDK. The route
 * does NOT apply a protocol version ceiling — the SDK handles era routing,
 * version validation, and error framing.
 *
 * Domain logic lives in:
 *   - lib/mcp/server.ts (McpServer factory + tool/resource/prompt registration)
 *   - lib/mcp/tools/index.ts (15 tool definitions + callTool dispatcher)
 *   - lib/mcp/resources/index.ts (6 resource definitions + readResource)
 *   - lib/mcp/prompts/index.ts (5 prompt definitions + getPrompt)
 */

import type { NextRequest } from "next/server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import {
  PROTOCOL_VERSION,
  jsonRpc,
  rpcError,
  allowedOrigin,
  type RpcRequest,
} from "@/lib/mcp/protocol";
import { mcpRateLimitResponse } from "@/lib/mcp/route-limit";
import { recordMcpRejection } from "@/lib/mcp/rejection-telemetry";
import { trustedClientIp } from "@/lib/mcp/untrusted";
import { createSigrankServer } from "@/lib/mcp/server";
// Compatibility bridge: legacy Exchange tool calls through /api/mcp are
// dispatched to the shared Exchange dispatcher. Exchange tools are NOT
// advertised in tools/list — callers should migrate to /api/exchange/mcp.
import {
  dispatchExchangeTool,
  isExchangeTool,
  resolveScopes,
  enforceScopeForCall,
} from "@/lib/exchange/mcp-server";
import {
  recordMcpCall,
  hashIp,
  deriveAuthTier,
} from "@/lib/exchange/mcp-observability";
import { classifyMcpToolResult, exchangeToolRefs } from "@/lib/mcp/tool-result";
import { requestHost } from "@/lib/infra/request-host";
import { captureServer } from "@/lib/infra/posthog/server";
import { posthogMcp } from "@/lib/mcp/server";

// ── SDK handler ─────────────────────────────────────────────────────────────
// createMcpHandler returns an object with a .fetch(request) method that
// handles both modern (2026-07-28) and legacy (2025-era) protocol traffic.
// The factory receives { era, authInfo?, requestInfo } — we use requestInfo
// to pass the request context to callTool for shareable URL generation.
/** Same cap as the Exchange route: a longer batch is refused before the SDK sees it. */
const MAX_BATCH_LENGTH = 10;

const mcpHandler = createMcpHandler(({ requestInfo }) => {
  // requestInfo is the standard Request object; cast to NextRequest for
  // callTool which may use req.nextUrl or headers.
  return createSigrankServer(requestInfo as NextRequest);
});

// ── POST handler ────────────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  // 1. Origin validation
  if (!allowedOrigin(req)) {
    await recordMcpRejection({ req, server: "sigrank", route: "/api/mcp", status: 403, reason: "origin_forbidden" });
    return new Response("Forbidden", { status: 403 });
  }
  const limited = await mcpRateLimitResponse(req, "main");
  if (limited) return limited;

  const startTime = Date.now();
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const clientName = req.headers.get("mcp-client-name") ?? undefined;
  const clientVersion = req.headers.get("mcp-client-version") ?? undefined;
  const ipHash = hashIp(trustedClientIp(req.headers));
  const host = requestHost(req);
  const requestTelemetry = {
    user_agent: req.headers.get("user-agent") ?? undefined,
    protocol_version: req.headers.get("mcp-protocol-version") ?? undefined,
  };

  // 2. Parse the request body to check for Exchange tool calls and record telemetry
  let message: RpcRequest;
  let rawBody: string;
  try {
    rawBody = await req.text();
    message = JSON.parse(rawBody) as RpcRequest;
  } catch {
    await recordMcpRejection({ req, server: "sigrank", route: "/api/mcp", status: 400, reason: "parse_error" });
    return rpcError(null, -32700, "Parse error", undefined, 400);
  }

  // A JSON-RPC batch (legacy 2025-era clients) of up to MAX_BATCH_LENGTH goes
  // to the SDK, which answers each message or refuses the batch as its protocol
  // era requires (initialize is never allowed inside a batch). tools/list items
  // are recorded here; SigRank tools/call items are recorded by the tool handler.
  // The Exchange bridge handles single messages only: an Exchange tool inside a
  // batch reaches the SDK, which does not register it, so it never runs.
  if (Array.isArray(message)) {
    const batch = message as unknown[];
    if (batch.length > MAX_BATCH_LENGTH) {
      await recordMcpRejection({ req, server: "sigrank", route: "/api/mcp", status: 400, reason: "batch_too_large", clientName });
      return rpcError(null, -32600, `Invalid Request: batch exceeds ${MAX_BATCH_LENGTH} messages`, undefined, 400);
    }
    const forwarded = new Headers(req.headers);
    forwarded.delete("content-length");
    forwarded.set("x-mcp-start-time", String(startTime));
    forwarded.set("x-request-id", requestId);
    const response = await mcpHandler.fetch(new Request(req.url, { method: "POST", headers: forwarded, body: rawBody }));
    // One row per accepted batch that lists tools, written only after the SDK
    // has answered, so a refused batch is never counted as a success.
    const toolsListItems = batch.filter(
      (item) => !!item && typeof item === "object" && (item as Partial<RpcRequest>).method === "tools/list",
    ).length;
    if (response.status < 400 && toolsListItems > 0) {
      await recordMcpCall({
        ...requestTelemetry,
        request_id: requestId,
        server_id: "sigrank",
        transport: "remote_mcp",
        operation: "tools_list",
        auth_tier: "anonymous",
        result: "success",
        duration_ms: Date.now() - startTime,
        ip_hash: ipHash,
        client_name: clientName,
        client_version: clientVersion,
        host,
        metadata: { batch: true, items: toolsListItems },
      });
    }
    try {
      return response;
    } finally {
      await posthogMcp?.flush().catch(() => {});
    }
  }

  if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    await recordMcpRejection({ req, server: "sigrank", route: "/api/mcp", status: 400, reason: "invalid_request", clientName });
    return rpcError(message?.id ?? null, -32600, "Invalid Request", undefined, 400);
  }

  const id = message.id ?? null;
  const method = message.method;

  // 3. Observability for initialize and tools/list
  if (method === "initialize") {
    await recordMcpCall({
      ...requestTelemetry,
      request_id: requestId,
      server_id: "sigrank",
      transport: "remote_mcp",
      operation: "initialize",
      protocol_version: message.params?.protocolVersion ?? requestTelemetry.protocol_version,
      client_info: message.params?.clientInfo,
      result: "success",
      duration_ms: Date.now() - startTime,
      ip_hash: ipHash,
      client_name: clientName,
      client_version: clientVersion,
      host,
    });
  }

  if (method === "tools/list") {
    await recordMcpCall({
      ...requestTelemetry,
      request_id: requestId,
      server_id: "sigrank",
      transport: "remote_mcp",
      operation: "tools_list",
      auth_tier: "anonymous",
      result: "success",
      duration_ms: Date.now() - startTime,
      ip_hash: ipHash,
      client_name: clientName,
      client_version: clientVersion,
      host,
    });
  }

  // 4. Exchange compatibility bridge for tools/call
  if (method === "tools/call") {
    const name = message.params?.name;
    if (typeof name === "string" && isExchangeTool(name)) {
      const args = message.params?.arguments;
      const toolArgs = args && typeof args === "object" && !Array.isArray(args)
        ? (args as Record<string, unknown>)
        : {};

      // Scope enforcement for Exchange tools
      const scopes = await resolveScopes(req);
      const scopeError = enforceScopeForCall(name, scopes);
      if (scopeError) {
        const authTier = deriveAuthTier(scopes);
        await recordMcpCall({
          ...requestTelemetry,
          request_id: requestId,
          server_id: "sigrank",
          transport: "remote_mcp",
          operation: "tools_call",
          tool_name: name,
          known_tool: true,
          auth_tier: authTier,
          scopes: [...scopes],
          result: "denied",
          error_code: "missing_scope",
          duration_ms: Date.now() - startTime,
          ip_hash: ipHash,
          client_name: clientName,
          client_version: clientVersion,
          host,
          metadata: { legacy_bridge: true },
        });
        return jsonRpc(id, scopeError);
      }

      // Dispatch to Exchange handler
      let result: unknown;
      try {
        result = await dispatchExchangeTool(name, toolArgs, req);
      } catch {
        await recordMcpCall({
          ...requestTelemetry,
          request_id: requestId,
          server_id: "sigrank",
          transport: "remote_mcp",
          operation: "tools_call",
          tool_name: name,
          known_tool: true,
          auth_tier: deriveAuthTier(scopes),
          scopes: [...scopes],
          result: "error",
          error_code: "internal_error",
          duration_ms: Date.now() - startTime,
          ip_hash: ipHash,
          client_name: clientName,
          client_version: clientVersion,
          host,
          metadata: { legacy_bridge: true },
        });
        return rpcError(id, -32603, "Internal error", { tool: name });
      }

      // Attach deprecation metadata to the text content
      if (result && typeof result === "object" && "content" in result) {
        const content = (result as { content: Array<{ type: string; text: string }> }).content;
        if (content[0]?.text) {
          try {
            const parsed = JSON.parse(content[0].text);
            parsed._deprecated_endpoint = true;
            parsed._migration_target = "https://signalaf.com/api/exchange/mcp";
            parsed._deprecation_notice = "Exchange tools have moved to the dedicated Contribution Exchange MCP at /api/exchange/mcp. This compatibility bridge will be removed on 2026-12-31.";
            parsed._removal_date = "2026-12-31";
            content[0].text = JSON.stringify(parsed, null, 2);
          } catch {
            content[0].text += '\n\n[DEPRECATED] Exchange tools have moved to /api/exchange/mcp (bridge removed 2026-12-31)';
          }
        }
      }

      // Record the legacy bridge call
      await recordMcpCall({
        ...requestTelemetry,
        request_id: requestId,
        server_id: "sigrank",
        transport: "remote_mcp",
        operation: "tools_call",
        tool_name: name,
        known_tool: true,
        auth_tier: deriveAuthTier(scopes),
        scopes: [...scopes],
        ...classifyMcpToolResult(result),
        ...exchangeToolRefs(name, toolArgs, result),
        duration_ms: Date.now() - startTime,
        ip_hash: ipHash,
        client_name: clientName,
        client_version: clientVersion,
        host,
        metadata: { legacy_bridge: true },
      });

      // Emit distinct migration telemetry event
      await captureServer(
        "mcp-legacy-bridge",
        "exchange_mcp_legacy_bridge_call",
        {
          tool_name: name,
          known_tool: true,
          migration_target: "https://signalaf.com/api/exchange/mcp",
          removal_date: "2026-12-31",
          client_name: clientName ?? null,
        },
      ).catch(() => {
        // Telemetry must never break the request
      });

      return jsonRpc(id, result);
    }

    // SigRank tool-call observability is recorded inside the tool handler in
    // lib/mcp/server.ts (after callTool returns) so it captures the ACTUAL
    // result and ACTUAL duration. The route stamps the per-request context
    // onto the forwarded request via headers below.

    // Intercept MCP client auth-probe tool calls. Some MCP clients (e.g.
    // Claude) send a synthetic `__verifymcp_auth_probe_<hash>__` tools/call
    // to test whether the server requires authentication. The SDK returns
    // a ProtocolError ("Tool not found") which PostHog captures as an
    // exception — 9 occurrences in the last week. Return a clean JSON-RPC
    // error ourselves so it doesn't surface as an unhandled exception.
    if (typeof name === "string" && name.startsWith("__verifymcp_auth_probe_") && name.endsWith("__")) {
      return jsonRpc(id, {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "Method not found", tool: name }) }],
      });
    }
  }

  // 5. Delegate to the SDK handler for standard MCP protocol methods
  // Reconstruct the request with the original body (we consumed it above).
  // Stamp observability context onto the forwarded request so the server
  // factory / tool handler can record accurate result + duration.
  const forwardedHeaders = new Headers(req.headers);
  forwardedHeaders.set("x-mcp-start-time", String(startTime));
  if (requestId) forwardedHeaders.set("x-request-id", requestId);

  const sdkRequest = new Request(req.url, {
    method: "POST",
    headers: forwardedHeaders,
    body: rawBody,
  });

  const response = await mcpHandler.fetch(sdkRequest);
  if (method === "server/discover" && response.status < 400) {
    // Stateless 2026-07-28 discovery, recorded as its own operation so the
    // legacy initialize / tools_list series keep their historical meaning.
    // Judged on HTTP status only: the body may be a stream and is not read here.
    await recordMcpCall({
      ...requestTelemetry,
      request_id: requestId,
      server_id: "sigrank",
      transport: "remote_mcp",
      operation: "server_discover",
      auth_tier: "anonymous",
      result: "success",
      duration_ms: Date.now() - startTime,
      ip_hash: ipHash,
      client_name: clientName,
      client_version: clientVersion,
      host,
    });
  }
  try {
    return response;
  } finally {
    await posthogMcp?.flush().catch(() => {});
  }
}

// ── GET handler ─────────────────────────────────────────────────────────────
// GET is used for SSE streams in legacy (2025-era) protocol mode
export async function GET(req: NextRequest) {
  if (!allowedOrigin(req)) {
    await recordMcpRejection({ req, server: "sigrank", route: "/api/mcp", status: 403, reason: "origin_forbidden" });
    return new Response("Forbidden", { status: 403 });
  }
  const response = await mcpHandler.fetch(req as unknown as Request);
  try {
    return response;
  } finally {
    await posthogMcp?.flush().catch(() => {});
  }
}

// ── DELETE handler ──────────────────────────────────────────────────────────
// DELETE is used for session cleanup in legacy (2025-era) protocol mode
export async function DELETE(req: NextRequest) {
  if (!allowedOrigin(req)) {
    await recordMcpRejection({ req, server: "sigrank", route: "/api/mcp", status: 403, reason: "origin_forbidden" });
    return new Response("Forbidden", { status: 403 });
  }
  const response = await mcpHandler.fetch(new Request(req.url, { method: "DELETE", headers: req.headers }));
  try {
    return response;
  } finally {
    await posthogMcp?.flush().catch(() => {});
  }
}
