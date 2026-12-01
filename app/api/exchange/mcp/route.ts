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
 * Invariants:
 * - No tool creates a Commitment, authorization, or settlement
 * - Every mutation response includes authoritative_exchange_state_advanced: false
 * - Scope filtering at tools/list AND enforcement at tools/call
 * - All existing SSRF, rate-limit, and idempotency protections preserved
 */

import type { NextRequest } from "next/server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { requestHost } from "@/lib/infra/request-host";
import { rpcError, allowedOrigin, type RpcRequest } from "@/lib/mcp/protocol";
import { recordMcpCall, hashIp } from "@/lib/exchange/mcp-observability";
import { createExchangeServer, type ExchangeObservability } from "@/lib/exchange/mcp-sdk-server";
import { recordMcpRejection } from "@/lib/mcp/rejection-telemetry";

export const dynamic = "force-dynamic";

/** JSON-RPC error code of an SDK response (plain JSON or a single SSE data frame). */
async function rpcErrorCodeOf(res: Response): Promise<{ code?: number; message?: string }> {
  try {
    let text = await res.clone().text();
    const frame = text.match(/^data:\s*(.+)$/m);
    if (frame) text = frame[1];
    const parsed = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
    return {
      code: typeof parsed.error?.code === "number" ? parsed.error.code : undefined,
      message: typeof parsed.error?.message === "string" ? parsed.error.message : undefined,
    };
  } catch {
    return {};
  }
}

// createMcpHandler: modern (2026-07-28 stateless) + legacy (2025-era) traffic.
// The factory runs per request; request context rides on stamped headers.
const mcpHandler = createMcpHandler(({ requestInfo }) => {
  const req = requestInfo as unknown as NextRequest;
  const h = req.headers;
  const obs: ExchangeObservability = {
    request_id: h.get("x-request-id") ?? crypto.randomUUID(),
    ip_hash: hashIp(h.get("x-forwarded-for")?.split(",")[0]?.trim()),
    client_name: h.get("mcp-client-name") ?? undefined,
    client_version: h.get("mcp-client-version") ?? undefined,
    user_agent: h.get("user-agent") ?? undefined,
    protocol_version: h.get("mcp-protocol-version") ?? undefined,
    host: requestHost(req),
    start_time: Number(h.get("x-mcp-start-time")) || Date.now(),
  };
  return createExchangeServer(req, obs);
}, {
  // Exchange tools emit no mid-call notifications; keep the plain-JSON
  // response body the pre-SDK route always returned.
  responseMode: "json",
});

export async function POST(req: NextRequest) {
  if (!allowedOrigin(req)) {
    await recordMcpRejection({ req, server: "contribution-exchange", route: "/api/exchange/mcp", status: 403, reason: "origin_forbidden" });
    return new Response("Forbidden", { status: 403 });
  }

  const startTime = Date.now();
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const clientName = req.headers.get("mcp-client-name") ?? undefined;
  const clientVersion = req.headers.get("mcp-client-version") ?? undefined;
  const ipHash = hashIp(req.headers.get("x-forwarded-for")?.split(",")[0]?.trim());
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

  // The body is read once here (envelope checks + lifecycle telemetry) and
  // handed to the SDK unchanged.
  let rawBody: string;
  let message: RpcRequest;
  try {
    rawBody = await req.text();
    message = JSON.parse(rawBody) as RpcRequest;
  } catch {
    await record({ operation: "invalid_request", result: "invalid_request", error_code: "parse_error" });
    return rpcError(null, -32700, "Parse error", undefined, 400);
  }

  if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    await record({ operation: "invalid_request", result: "invalid_request", error_code: "invalid_request" });
    return rpcError(message?.id ?? null, -32600, "Invalid Request", undefined, 400);
  }

  const id = message.id ?? null;
  const method = message.method;

  if (method === "initialize") {
    // Recorded even for an unsupported requested version: the SDK negotiates
    // (a legacy initialize with an unknown version is answered with the
    // server's latest, per the 2025 lifecycle) and clients retry or disconnect.
    await record({
      operation: "initialize",
      protocol_version: (message.params?.protocolVersion as string | undefined) ?? requestTelemetry.protocol_version,
      client_info: message.params?.clientInfo,
      result: "success",
    });
  }

  if (method === "tools/call" && typeof message.params?.name !== "string") {
    await record({ operation: "tools_call", result: "invalid_request", error_code: "missing_tool_name" });
    return rpcError(id, -32602, "Invalid params", { required: "params.name" });
  }

  // Stamp observability context for the factory / handlers (tools/list and
  // tools/call are recorded there, with the actual scopes, result and duration).
  const forwardedHeaders = new Headers(req.headers);
  forwardedHeaders.set("x-mcp-start-time", String(startTime));
  forwardedHeaders.set("x-request-id", requestId);
  // The pre-SDK route never required an Accept header; keep accepting such
  // clients (the SDK's Streamable HTTP transport otherwise answers 406).
  const accept = forwardedHeaders.get("accept") ?? "";
  const clientAcceptsSse = accept.includes("text/event-stream");
  if (!(accept.includes("application/json") && clientAcceptsSse)) {
    forwardedHeaders.set("accept", "application/json, text/event-stream");
  }
  const sdkRequest = new Request(req.url, { method: "POST", headers: forwardedHeaders, body: rawBody });

  const response = await mcpHandler.fetch(sdkRequest);

  // Rejections the SDK produced before any handler ran.
  if (response.status >= 400 || method !== "tools/list" && method !== "tools/call" && method !== "initialize") {
    const { code, message: errMessage } = await rpcErrorCodeOf(response);
    if (code === -32022 || (response.status === 400 && /unsupported protocol version/i.test(errMessage ?? ""))) {
      await record({ operation: "invalid_request", result: "invalid_request", error_code: "unsupported_protocol" });
    } else if (code === -32601) {
      await record({
        operation: "unsupported_method",
        result: "error",
        error_code: "method_not_found",
        metadata: { method: method.slice(0, 64) },
      });
    }
  }
  return clientAcceptsSse ? response : sseToJson(response);
}

/**
 * The SDK's legacy leg frames a single reply as one SSE event. A client that
 * did not ask for text/event-stream gets the plain JSON body the route has
 * always returned (Exchange tools never stream, so there is exactly one frame).
 */
async function sseToJson(res: Response): Promise<Response> {
  if (!res.headers.get("content-type")?.includes("text/event-stream")) return res;
  const frame = (await res.text()).match(/^data:\s*(.+)$/m);
  if (!frame) return res;
  const headers = new Headers(res.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Response(frame[1], { status: res.status, headers });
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
