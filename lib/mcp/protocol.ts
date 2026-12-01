/**
 * lib/mcp/protocol.ts — Shared MCP protocol helpers used by both the SigRank
 * and Contribution Exchange MCP routes.
 *
 * Both routes serve the same MCP protocol version but have distinct server
 * identities, tool catalogs, and instructions. These helpers ensure
 * consistent wire-level behavior without coupling the two products.
 *
 * NOTE: all MCP routes (/api/mcp, /api/exchange/mcp, the Analyst route)
 * delegate protocol negotiation and lifecycle entirely to createMcpHandler in
 * the SDK (modern 2026-07-28 + legacy 2025-era). There is deliberately no
 * route-side version allowlist or negotiation helper here; the versions the
 * routes serve are the SDK's, and lib/mcp/contract.ts records which of them
 * are advertised (drift-tested against the SDK).
 * PROTOCOL_VERSION below is only the value stamped in the MCP-Protocol-Version
 * header of route-generated (non-SDK) responses.
 */

import { allowedOrigin } from "@/lib/mcp/security";
export { allowedOrigin };

export const PROTOCOL_VERSION = "2025-06-18";
export type RpcId = string | number | null;

export type RpcRequest = {
  jsonrpc?: string;
  id?: RpcId;
  method?: string;
  params?: Record<string, unknown>;
};

export function jsonRpc(id: RpcId, result: unknown, status = 200) {
  return Response.json(
    { jsonrpc: "2.0", id, result },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
      },
    },
  );
}

export function rpcError(
  id: RpcId,
  code: number,
  message: string,
  data?: unknown,
  status = 200,
) {
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      error: { code, message, ...(data === undefined ? {} : { data }) },
    },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
      },
    },
  );
}

export function textResult(value: unknown, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}
