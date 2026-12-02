/**
 * lib/mcp/security.ts — Origin validation and security helpers for MCP routes.
 *
 * Extracted from lib/mcp/protocol.ts as Phase 2 of the MCP structural
 * renovation. protocol.ts re-exports allowedOrigin from here for backward
 * compatibility.
 */

import type { NextRequest } from "next/server";

/**
 * Origins OpenAI's plugin portal and ChatGPT send when they connect to the
 * public Analyst MCP server. The portal's setup scan was refused with 403
 * without them. Only the Analyst plugin route passes this set; every other
 * MCP route keeps the same-origin rule.
 */
export const OPENAI_CLIENT_ORIGINS: ReadonlySet<string> = new Set([
  "https://platform.openai.com",
  "https://chatgpt.com",
]);

/**
 * Requests without an Origin header (server-to-server clients) are allowed.
 * A browser Origin must match the server's own origin or, when a route opts
 * in, one of `trusted` exactly.
 */
export function allowedOrigin(req: NextRequest, trusted?: ReadonlySet<string>): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  return origin === req.nextUrl.origin || (trusted?.has(origin) ?? false);
}
