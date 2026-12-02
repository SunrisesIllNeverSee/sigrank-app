/**
 * app/api/exchange/mcp/route.ts — Contribution Exchange MCP endpoint.
 *
 * This is the dedicated MCP server for the Contribution Exchange, separate
 * from the SigRank MCP at /api/mcp. Both routes share the same Exchange
 * handlers and business logic via lib/exchange/mcp-server.ts, but have
 * distinct server identities, tool catalogs, and instructions.
 *
 * Server identity: contribution-exchange
 * Tool catalog: 10 Exchange tools (6 read-only + 4 mutation)
 * Transport: Streamable HTTP (POST-based JSON-RPC), protocol negotiation and
 * lifecycle (legacy 2025-era sessions AND stateless 2026-07-28) owned by the
 * SDK's createMcpHandler. Exchange surface: lib/exchange/mcp-sdk-server.ts.
 *
 * Route code that remains on top of the SDK (each one justified, each pinned by
 * __tests__/mcp/exchange-sdk-protocol.test.ts or the conformance matrix):
 * - Origin check (403) and GET/DELETE 405 (Allow: POST), preserved from the
 *   pre-migration route.
 * - Telemetry: the body is parsed once for lifecycle/rejection telemetry, and
 *   every SDK rejection is recorded with a bounded error_code.
 * - Unexpected handler failures: the adapter throws a fixed generic -32603 (no
 *   internal text); the route maps it to HTTP 500 like the pre-migration route.
 * - Non-object tools/call `arguments` are coerced to {} before the SDK sees them
 *   so the pre-migration tool-level `invalid_arguments` result is kept.
 * - Accept leniency: a client that does not offer both application/json and
 *   text/event-stream (curl, health probes, older registries) is still served,
 *   as the pre-migration route did; the SDK would answer 406. Such clients get
 *   a plain JSON body (single SSE frame unwrapped).
 * - JSON-RPC batches: arrays longer than MAX_BATCH_LENGTH (10) are rejected here
 *   (400, -32600) before the SDK; shorter ones go to the SDK, which decides per
 *   negotiated era (accepted by legacy 2025-03-26, rejected for later eras).
 *   A batch of N is charged N slots of the per-IP "exchange" rate limit.
 *
 * Invariants:
 * - No tool creates a Commitment, authorization, or settlement
 * - Every mutation response includes authoritative_exchange_state_advanced: false
 * - Scope filtering at tools/list AND enforcement at tools/call
 * - All existing SSRF, rate-limit, and idempotency protections preserved
 */

import type { NextRequest } from "next/server";
import { createMcpHandler, DEFAULT_MAX_REQUEST_BODY_SIZE } from "@modelcontextprotocol/server";
import { requestHost } from "@/lib/infra/request-host";
import { rpcError, allowedOrigin, type RpcRequest } from "@/lib/mcp/protocol";
import { mcpRateLimitResponse } from "@/lib/mcp/route-limit";
import { trustedClientIp } from "@/lib/mcp/untrusted";
import { recordMcpCall, hashIp } from "@/lib/exchange/mcp-observability";
import {
  createExchangeServer,
  INTERNAL_ERROR_MESSAGE,
  type ExchangeObservability,
  type ExchangeRequestState,
} from "@/lib/exchange/mcp-sdk-server";
import { recordMcpRejection } from "@/lib/mcp/rejection-telemetry";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = DEFAULT_MAX_REQUEST_BODY_SIZE;
/** At most this many distinct SDK rejections are recorded for one (batch) request. */
const MAX_REJECTIONS_RECORDED = 10;
/**
 * Longest JSON-RPC batch accepted (legacy 2025-03-26 era). Longer arrays are
 * rejected before the SDK: each element writes a telemetry row and may do a
 * DNS lookup plus an outbound fetch, so an unbounded batch amplifies one
 * anonymous request into thousands of side effects.
 */
const MAX_BATCH_LENGTH = 10;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);

/** Request-scoped state, handed to the per-request factory through a stamped header. */
const requestStates = new Map<string, ExchangeRequestState>();
const STATE_HEADER = "x-mcp-state-token";

/**
 * Bounded error_code for an SDK-originated rejection. Values are a closed set
 * (never derived from caller text), so telemetry cardinality stays fixed.
 */
function classifyRejection(status: number, code: number | undefined, message: string | undefined): string {
  if (status === 415) return "unsupported_media_type";
  if (status === 406) return "not_acceptable";
  if (status === 413) return "payload_too_large";
  if (status === 405) return "method_not_allowed";
  if (code === -32022 || /unsupported protocol version/i.test(message ?? "")) return "unsupported_protocol";
  switch (code) {
    case -32020: return "header_mismatch";
    case -32602: return "invalid_params";
    case -32600: return "invalid_request";
    case -32700: return "parse_error";
    case -32603: return "internal_error";
    default: return "sdk_rejected";
  }
}

/**
 * Every JSON-RPC message in an SDK response: plain JSON (object or array) or
 * SSE, where the data lines of one event are concatenated (SSE framing) and
 * empty priming events are skipped.
 */
function parseMessages(text: string, contentType: string): Json[] {
  const t = text.trim();
  if (!t) return [];
  const out: unknown[] = [];
  const push = (v: unknown) => (Array.isArray(v) ? out.push(...v) : out.push(v));
  if (contentType.includes("text/event-stream")) {
    for (const event of t.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""))
        .join("\n");
      if (!data.trim()) continue;
      try { push(JSON.parse(data)); } catch { /* not JSON: ignore */ }
    }
  } else {
    try { push(JSON.parse(t)); } catch { /* not JSON: ignore */ }
  }
  return out.filter(isObject);
}

const isRpcResponse = (m: Json) => "result" in m || "error" in m;

// createMcpHandler: modern (2026-07-28 stateless) + legacy (2025-era) traffic.
// The factory runs per request; request context rides on stamped headers.
const mcpHandler = createMcpHandler(({ requestInfo }) => {
  const req = requestInfo as unknown as NextRequest;
  const h = req.headers;
  const obs: ExchangeObservability = {
    request_id: h.get("x-request-id") ?? crypto.randomUUID(),
    ip_hash: hashIp(trustedClientIp(h)),
    client_name: h.get("mcp-client-name") ?? undefined,
    client_version: h.get("mcp-client-version") ?? undefined,
    user_agent: h.get("user-agent") ?? undefined,
    protocol_version: h.get("mcp-protocol-version") ?? undefined,
    host: requestHost(req),
    start_time: Number(h.get("x-mcp-start-time")) || Date.now(),
    state: requestStates.get(h.get(STATE_HEADER) ?? ""),
  };
  return createExchangeServer(req, obs);
}, {
  // Exchange tools emit no mid-call notifications; keep the plain-JSON
  // response body the pre-SDK route always returned.
  responseMode: "json",
  maxRequestBodySize: MAX_BODY_BYTES,
});

/** Read the body as text, refusing (null) once it exceeds MAX_BODY_BYTES. */
async function readBoundedBody(req: NextRequest): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(buf);
}

/**
 * Non-object tools/call `arguments` are coerced to {} so the Exchange handler
 * returns its tool-level `invalid_arguments` result (pre-migration behaviour)
 * instead of the SDK's -32602. Returns true when anything was changed.
 */
function coerceToolArguments(message: unknown): boolean {
  let changed = false;
  for (const m of Array.isArray(message) ? message : [message]) {
    if (!isObject(m) || m.method !== "tools/call" || !isObject(m.params)) continue;
    if ("arguments" in m.params && m.params.arguments !== undefined && !isObject(m.params.arguments)) {
      m.params.arguments = {};
      changed = true;
    }
  }
  return changed;
}

export async function POST(req: NextRequest) {
  if (!allowedOrigin(req)) {
    await recordMcpRejection({ req, server: "contribution-exchange", route: "/api/exchange/mcp", status: 403, reason: "origin_forbidden" });
    return new Response("Forbidden", { status: 403 });
  }
  // Per-IP route cap (shared "exchange" scope), applied before the body is read.
  const limited = await mcpRateLimitResponse(req, "exchange");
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
  const record = (fields: Omit<Parameters<typeof recordMcpCall>[0], "request_id" | "server_id" | "transport" | "ip_hash" | "client_name" | "client_version" | "host" | "duration_ms">) =>
    recordMcpCall({
      ...requestTelemetry,
      request_id: requestId,
      server_id: "contribution-exchange",
      transport: "remote_mcp",
      duration_ms: Date.now() - startTime,
      ip_hash: ipHash,
      client_name: clientName,
      client_version: clientVersion,
      host,
      ...fields,
    });

  // The body is read once here (bounded; envelope checks + telemetry) and
  // handed to the SDK (unchanged except for the tools/call arguments coercion).
  let rawBody = await readBoundedBody(req);
  if (rawBody === null) {
    await recordMcpRejection({ req, server: "contribution-exchange", route: "/api/exchange/mcp", status: 413, reason: "payload_too_large", clientName });
    return rpcError(null, -32600, `Payload Too Large: Request body must not exceed ${MAX_BODY_BYTES} bytes`, undefined, 413);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    await recordMcpRejection({ req, server: "contribution-exchange", route: "/api/exchange/mcp", status: 400, reason: "parse_error", clientName });
    return rpcError(null, -32700, "Parse error", undefined, 400);
  }

  // Arrays (JSON-RPC batches) go straight to the SDK, which decides per era.
  const isBatch = Array.isArray(parsed);
  if (isBatch) {
    const length = (parsed as unknown[]).length;
    if (length > MAX_BATCH_LENGTH) {
      // Pre-handler rejection: bounded rejection path (never counted as a call).
      await recordMcpRejection({ req, server: "contribution-exchange", route: "/api/exchange/mcp", status: 400, reason: "batch_too_large", clientName });
      return rpcError(null, -32600, `Invalid Request: batch exceeds ${MAX_BATCH_LENGTH} messages`, undefined, 400);
    }
    // The limiter has no weighting: a batch of N counts as N requests, so the
    // extra N-1 slots are charged here (the first was charged above).
    for (let i = 1; i < length; i++) {
      const over = await mcpRateLimitResponse(req, "exchange");
      if (over) return over;
    }
  }
  const message = (isBatch ? undefined : parsed) as RpcRequest | undefined;
  if (!isBatch && (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string")) {
    await recordMcpRejection({ req, server: "contribution-exchange", route: "/api/exchange/mcp", status: 400, reason: "invalid_request", clientName });
    return rpcError((message as RpcRequest | undefined)?.id ?? null, -32600, "Invalid Request", undefined, 400);
  }

  const id = message?.id ?? null;
  const method = message?.method;

  if (method === "tools/call" && typeof message?.params?.name !== "string") {
    await recordMcpRejection({ req, server: "contribution-exchange", route: "/api/exchange/mcp", status: 200, reason: "missing_tool_name", operation: "tools_call", clientName });
    return rpcError(id, -32602, "Invalid params", { required: "params.name" });
  }

  if (coerceToolArguments(parsed)) rawBody = JSON.stringify(parsed);

  // Stamp observability context for the factory / handlers (tools/list and
  // tools/call are recorded there, with the actual scopes, result and duration).
  const state: ExchangeRequestState = { recorded: false };
  const token = crypto.randomUUID();
  const forwardedHeaders = new Headers(req.headers);
  forwardedHeaders.set("x-mcp-start-time", String(startTime));
  forwardedHeaders.set("x-request-id", requestId);
  forwardedHeaders.set(STATE_HEADER, token);
  // The pre-SDK route never required an Accept header; keep accepting such
  // clients (the SDK's Streamable HTTP transport otherwise answers 406).
  const accept = forwardedHeaders.get("accept") ?? "";
  const clientAcceptsSse = accept.includes("text/event-stream");
  if (!(accept.includes("application/json") && clientAcceptsSse)) {
    forwardedHeaders.set("accept", "application/json, text/event-stream");
  }
  // The body may have been rewritten above (argument coercion), so the incoming
  // content-length no longer matches it; let Request compute its own.
  forwardedHeaders.delete("content-length");
  const sdkRequest = new Request(req.url, { method: "POST", headers: forwardedHeaders, body: rawBody });

  let response: Response;
  let bodyText: string;
  try {
    requestStates.set(token, state);
    response = await mcpHandler.fetch(sdkRequest);
    bodyText = await response.text();
  } finally {
    requestStates.delete(token);
  }
  const contentType = response.headers.get("content-type") ?? "";
  const isSse = contentType.includes("text/event-stream");
  const messages = parseMessages(bodyText, contentType);
  const responses = messages.filter(isRpcResponse);
  const errors = responses.filter((m) => isObject(m.error));
  const codeOf = (m: Json) => (isObject(m.error) && typeof m.error.code === "number" ? m.error.code : undefined);
  const textOf = (m: Json) => (isObject(m.error) && typeof m.error.message === "string" ? m.error.message : undefined);

  // SDK-originated rejections go through the bounded rejection path (per-instance budget,
  // sigrank_traffic = 'rejected', PostHog mcp_request_rejected), never as calls.
  const sdkReject = (status: number, errorCode: string, operation?: "initialize") =>
    recordMcpRejection({
      req, server: "contribution-exchange", route: "/api/exchange/mcp", status, reason: errorCode === "internal_error" ? "internal_error" : "sdk_rejected",
      errorCode, ...(operation ? { operation } : {}), clientName,
    });

  // ── Telemetry for what the SDK decided (handlers record their own rows) ──
  if (method === "initialize") {
    // A legacy initialize with an unknown version is answered with the server's
    // latest (a legitimate 200); anything the SDK rejected is not a success.
    const err = errors[0];
    const initVersion = (message?.params?.protocolVersion as string | undefined) ?? requestTelemetry.protocol_version;
    const clientInfo = message?.params?.clientInfo;
    if (response.status < 400 && !err) {
      await record({ operation: "initialize", protocol_version: initVersion, client_info: clientInfo, result: "success" });
    } else {
      await sdkReject(response.status, classifyRejection(response.status, err ? codeOf(err) : undefined, err ? textOf(err) : undefined), "initialize");
    }
  } else if (method === "server/discover" && response.status < 400 && errors.length === 0) {
    // Stateless 2026-07-28 discovery: its own operation, so the legacy
    // initialize / tools_list series keep their historical meaning.
    await record({ operation: "server_discover", result: "success" });
  } else if (response.status >= 400 && errors.length === 0) {
    // Rejected with no JSON-RPC error body (415/406/413 plain responses...).
    await sdkReject(response.status, classifyRejection(response.status, undefined, undefined));
  } else {
    const seen = new Set<string>();
    // Handlers record their own internal_error rows; skip only that many -32603
    // responses, so a separate SDK-level -32603 in the same batch is still recorded.
    let handlerInternalErrors = state.internalErrorsRecorded ?? 0;
    for (const err of errors) {
      const code = codeOf(err);
      if (code === -32603 && handlerInternalErrors > 0) { handlerInternalErrors--; continue; }
      const key = `${code}:${JSON.stringify(err.id ?? null)}`;
      if (seen.has(key) || seen.size >= MAX_REJECTIONS_RECORDED) continue;
      seen.add(key);
      if (code === -32601) {
        await recordMcpRejection({
          req, server: "contribution-exchange", route: "/api/exchange/mcp", status: response.status, reason: "sdk_rejected",
          errorCode: "method_not_found", operation: "unsupported_method", result: "error", clientName,
          ...(method && /^[A-Za-z0-9_./-]{1,64}$/.test(method) ? { method } : {}),
        });
      } else if (code === -32603) {
        await sdkReject(response.status, "internal_error");
      } else {
        await sdkReject(response.status, classifyRejection(response.status, code, textOf(err)));
      }
    }
  }

  // ── Response shaping ──
  const only = responses.length === 1 && messages.length >= 1 && !isBatch ? responses[0] : undefined;

  // Unexpected handler failure: fixed generic body, HTTP 500 (as before the migration).
  if (only && codeOf(only) === -32603) {
    return rpcError((only.id as string | number | null | undefined) ?? null, -32603, INTERNAL_ERROR_MESSAGE, undefined, 500);
  }

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  // Restore the pre-migration negotiated-version header on initialize.
  if (method === "initialize" && only && isObject(only.result) && typeof only.result.protocolVersion === "string") {
    headers.set("MCP-Protocol-Version", only.result.protocolVersion);
  }

  if (!clientAcceptsSse && isSse && responses.length > 0) {
    // This client did not ask for text/event-stream: give it the plain JSON the
    // route has always returned (Exchange emits no notifications, so the
    // response message(s) are the whole exchange). Drop SSE-only headers.
    for (const h of ["connection", "x-accel-buffering", "cache-control"]) headers.delete(h);
    headers.set("cache-control", "no-store");
    headers.set("content-type", "application/json");
    const payload = isBatch || responses.length > 1 ? responses : responses[0];
    return new Response(JSON.stringify(payload), { status: response.status, headers });
  }
  return new Response(bodyText === "" ? null : bodyText, { status: response.status, statusText: response.statusText, headers });
}

export async function GET() {
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "POST" },
  });
}

export async function DELETE() {
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "POST" },
  });
}
