/**
 * lib/exchange/mcp-sdk-server.ts — SDK-managed MCP server for the Contribution
 * Exchange (/api/exchange/mcp).
 *
 * Protocol negotiation and lifecycle (legacy 2025-03-26 / 2025-06-18 /
 * 2025-11-25 initialize handshake AND the stateless 2026-07-28 per-request
 * envelope + server/discover) are owned by createMcpHandler in
 * @modelcontextprotocol/server. This module only supplies the Exchange
 * surface: it registers tools/list and tools/call on the SDK's low-level
 * Server and delegates to the existing Exchange definitions and dispatcher in
 * lib/exchange/mcp-server.ts, unchanged.
 *
 * A low-level Server (rather than McpServer.registerTool) is used on purpose
 * so that the pre-migration contract is preserved byte for byte:
 *   - tools/list advertises only the tools the caller's scopes allow, using
 *     the original JSON Schemas;
 *   - tools/call does NOT pre-validate arguments (the Exchange handlers return
 *     their own structured `invalid_arguments` results). The one exception is a
 *     non-object `arguments` value, which the route coerces to `{}` before the
 *     SDK sees it (see route.ts) so the pre-migration `invalid_arguments`
 *     result is kept instead of an SDK -32602;
 *   - a call to a tool outside the caller's scopes returns the same
 *     `missing_scope` result object (not a protocol error).
 */

import {
  Server,
  PROTOCOL_VERSION_META_KEY,
  ProtocolError,
  ProtocolErrorCode,
} from "@modelcontextprotocol/server";
import type { NextRequest } from "next/server";
import {
  EXCHANGE_SERVER_INFO,
  EXCHANGE_INSTRUCTIONS,
  filterExchangeToolsByScope,
  dispatchExchangeTool,
  isExchangeTool,
  resolveScopes,
  enforceScopeForCall,
  type ExchangeScope,
} from "@/lib/exchange/mcp-server";
import {
  recordMcpCall,
  deriveAgentIdentity,
  deriveAuthTier,
} from "@/lib/exchange/mcp-observability";
import { classifyMcpToolResult, exchangeToolRefs } from "@/lib/mcp/tool-result";

/**
 * Mutable per-request flag shared between the route and the handlers: set once
 * a handler has recorded its own telemetry row, so the route never records the
 * same request twice.
 */
export interface ExchangeRequestState {
  recorded: boolean;
  /** How many -32603 responses a handler already recorded as internal_error. */
  internalErrorsRecorded?: number;
}

/** Fixed, caller-safe message for any unexpected handler failure. */
export const INTERNAL_ERROR_MESSAGE = "Internal error";

/** Per-request context stamped by the route and read by the handlers. */
export interface ExchangeObservability {
  request_id: string;
  ip_hash: string | undefined;
  client_name: string | undefined;
  client_version: string | undefined;
  user_agent: string | undefined;
  protocol_version: string | undefined;
  host: string | undefined;
  start_time: number;
  /** Set by the route; handlers flip `recorded` when they write their own row. */
  state?: ExchangeRequestState;
}

type Json = Record<string, unknown>;
type CallFields = Omit<
  Parameters<typeof recordMcpCall>[0],
  "request_id" | "server_id" | "transport" | "user_agent" | "protocol_version" | "ip_hash" | "client_name" | "client_version" | "host"
>;

function protocolVersionOf(obs: ExchangeObservability, params: Json | undefined): string | undefined {
  if (obs.protocol_version) return obs.protocol_version;
  const meta = params?._meta;
  if (meta && typeof meta === "object") {
    const v = (meta as Json)[PROTOCOL_VERSION_META_KEY];
    if (typeof v === "string") return v;
  }
  return undefined;
}

/**
 * Build the Exchange MCP server for one request. Called per request by
 * createMcpHandler; scopes are resolved lazily (at most once) so discovery /
 * lifecycle traffic never hits the key store.
 */
export function createExchangeServer(req: NextRequest, obs: ExchangeObservability): Server {
  const server = new Server(
    { ...EXCHANGE_SERVER_INFO },
    {
      capabilities: { tools: { listChanged: false } },
      instructions: EXCHANGE_INSTRUCTIONS,
    },
  );

  let scopesPromise: Promise<Set<ExchangeScope>> | undefined;
  const scopes = () => (scopesPromise ??= resolveScopes(req));

  const base = (protocol_version: string | undefined) => ({
    request_id: obs.request_id,
    server_id: "contribution-exchange" as const,
    transport: "remote_mcp" as const,
    user_agent: obs.user_agent,
    protocol_version,
    ip_hash: obs.ip_hash,
    client_name: obs.client_name,
    client_version: obs.client_version,
    host: obs.host,
  });
  const agentIdentity = () =>
    deriveAgentIdentity(
      req.headers.get("x-exchange-actor-id"),
      req.headers.get("x-exchange-agent-key") ?? req.headers.get("x-exchange-proposer-key"),
    );

  const markRecorded = () => {
    if (obs.state) obs.state.recorded = true;
  };

  /**
   * Unexpected failure (scope resolution, dispatch, key store, database...).
   * The underlying message can contain internal detail (Postgrest/fetch text),
   * so it is never returned: the caller gets a fixed generic -32603 and the
   * route maps it to HTTP 500, as the pre-migration route did (Next's generic
   * 500). Telemetry carries only the bounded code `internal_error`.
   */
  const failInternal = async (
    pv: string | undefined,
    fields: Omit<CallFields, "result" | "error_code" | "duration_ms">,
  ): Promise<never> => {
    markRecorded();
    if (obs.state) obs.state.internalErrorsRecorded = (obs.state.internalErrorsRecorded ?? 0) + 1;
    try {
      await recordMcpCall({
        ...base(pv),
        ...fields,
        result: "error",
        error_code: "internal_error",
        duration_ms: Date.now() - obs.start_time,
      });
    } catch {
      /* telemetry is best effort */
    }
    throw new ProtocolError(ProtocolErrorCode.InternalError, INTERNAL_ERROR_MESSAGE);
  };

  server.setRequestHandler("tools/list", async (request) => {
    const pv = protocolVersionOf(obs, request.params as Json | undefined);
    let granted: Set<ExchangeScope>;
    let tools: ReturnType<typeof filterExchangeToolsByScope>;
    try {
      granted = await scopes();
      tools = filterExchangeToolsByScope(granted);
    } catch {
      return failInternal(pv, { operation: "tools_list" });
    }
    markRecorded();
    await recordMcpCall({
      ...base(pv),
      operation: "tools_list",
      auth_tier: deriveAuthTier(granted),
      scopes: [...granted],
      agent_identity: agentIdentity(),
      result: "success",
      duration_ms: Date.now() - obs.start_time,
    });
    // The definitions are `as const` literals; the SDK result type wants mutable shapes.
    return { tools: tools as unknown as Array<Json> } as never;
  });

  server.setRequestHandler("tools/call", async (request) => {
    const name = request.params.name;
    const rawArgs = request.params.arguments;
    const args: Json =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Json) : {};
    const pv = protocolVersionOf(obs, request.params as unknown as Json);

    let granted: Set<ExchangeScope>;
    let scopeError: Record<string, unknown> | null;
    try {
      granted = await scopes();
      scopeError = enforceScopeForCall(name, granted);
    } catch {
      return failInternal(pv, { operation: "tools_call", tool_name: name, known_tool: isExchangeTool(name) });
    }
    if (scopeError) {
      markRecorded();
      await recordMcpCall({
        ...base(pv),
        operation: "tools_call",
        tool_name: name,
        known_tool: isExchangeTool(name),
        auth_tier: deriveAuthTier(granted),
        scopes: [...granted],
        result: "denied",
        error_code: "missing_scope",
        duration_ms: Date.now() - obs.start_time,
      });
      return scopeError as never;
    }

    let result: Awaited<ReturnType<typeof dispatchExchangeTool>>;
    try {
      result = await dispatchExchangeTool(name, args, req);
    } catch {
      return failInternal(pv, {
        operation: "tools_call",
        tool_name: name,
        known_tool: isExchangeTool(name),
        auth_tier: deriveAuthTier(granted),
        scopes: [...granted],
        agent_identity: agentIdentity(),
      });
    }
    const targetDomain =
      typeof args.target_domain === "string"
        ? args.target_domain
        : typeof args.domain === "string"
          ? args.domain
          : undefined;
    markRecorded();
    await recordMcpCall({
      ...base(pv),
      operation: "tools_call",
      tool_name: name,
      known_tool: isExchangeTool(name),
      target_domain: targetDomain,
      auth_tier: deriveAuthTier(granted),
      scopes: [...granted],
      agent_identity: agentIdentity(),
      ...classifyMcpToolResult(result),
      ...exchangeToolRefs(name, args, result),
      duration_ms: Date.now() - obs.start_time,
    });
    return result as never;
  });

  return server;
}
