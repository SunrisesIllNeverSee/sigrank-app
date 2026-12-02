/**
 * lib/mcp/security.ts — Origin validation and security helpers for MCP routes.
 *
 * Extracted from lib/mcp/protocol.ts as Phase 2 of the MCP structural
 * renovation. protocol.ts re-exports allowedOrigin from here for backward
 * compatibility.
 */

import type { NextRequest } from "next/server";

/**
 * Browser-style origins of MCP clients that connect to these servers directly.
 * OpenAI's plugin portal sends one of these when it scans the server; without
 * them, setup is refused with 403. Exact matches only: every other cross-origin
 * request is still rejected, which keeps the DNS-rebinding protection.
 */
const TRUSTED_CLIENT_ORIGINS: ReadonlySet<string> = new Set([
  "https://platform.openai.com",
  "https://chatgpt.com",
  "https://chat.openai.com",
]);

export function allowedOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  return origin === req.nextUrl.origin || TRUSTED_CLIENT_ORIGINS.has(origin);
}
