import { createMcpHandler } from "@modelcontextprotocol/server";
import type { NextRequest } from "next/server";
import { createDocumentationServer } from "@/lib/agent-docs/server";
import { allowedOrigin } from "@/lib/mcp/security";
import { boundedBody } from "@/lib/agent-docs/body";

export const runtime = "nodejs";
const handler = createMcpHandler(() => createDocumentationServer());

async function handle(req: NextRequest) {
  if (!allowedOrigin(req)) return new Response("Forbidden", { status: 403 });
  if (req.method === "POST") {
    const body = await boundedBody(req);
    if (!body) return Response.json({ error: "Request exceeds 16384 bytes" }, { status: 413 });
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
      if (Array.isArray(parsed) && parsed.length > 10) {
        return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batch exceeds 10 messages" } }, { status: 400 });
      }
    } catch {
      // The SDK supplies the protocol-specific parse error.
    }
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    return handler.fetch(new Request(req.url, { method: "POST", headers, body }));
  }
  return handler.fetch(req);
}

export { handle as POST, handle as GET, handle as DELETE };
