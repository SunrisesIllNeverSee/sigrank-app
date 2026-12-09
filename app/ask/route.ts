import type { NextRequest } from "next/server";
import { z } from "zod";
import { searchPublicDocuments } from "@/lib/agent-docs/catalog";
import { boundedBody } from "@/lib/agent-docs/body";
import { allowedOrigin } from "@/lib/mcp/security";

const requestSchema = z.object({
  query: z.object({ text: z.string().trim().min(1).max(500), site: z.string().optional() }),
  prefer: z.object({ streaming: z.boolean().optional(), mode: z.string().optional(), response_format: z.string().optional() }).optional(),
  meta: z.object({ version: z.string().optional(), remember: z.boolean().optional() }).optional(),
});
/** Accepts signalaf.com, https://signalaf.com, or a signalaf.com URL whose path narrows the search. */
function siteScope(site: string | undefined): { pathPrefix: string } | null {
  if (!site) return { pathPrefix: "" };
  try {
    const url = new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`);
    if (!["signalaf.com", "www.signalaf.com"].includes(url.hostname)) return null;
    return { pathPrefix: url.pathname };
  } catch { return null; }
}
function failure(code: string, message: string, status = 200) {
  return Response.json({ _meta: { response_type: "failure", version: "0.55" }, error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  if (!allowedOrigin(req)) return failure("INVALID_QUERY", "Origin is not permitted", 403);
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return failure("INVALID_QUERY", "Use application/json", 415);
  const bytes = await boundedBody(req, 8192);
  if (!bytes) return failure("TOKEN_LIMIT", "Request exceeds 8192 bytes", 413);
  let input;
  try { input = requestSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes))); }
  catch { return failure("INVALID_QUERY", "Malformed JSON", 400); }
  if (!input.success) return failure("INVALID_QUERY", "Provide query.text with 1–500 characters", 400);
  const { query, prefer, meta } = input.data;
  if (meta?.version && meta.version !== "0.55") return failure("UNSUPPORTED_VERSION", "Supported NLWeb version: 0.55");
  if (meta?.remember) return failure("UNSUPPORTED_MODE", "This stateless endpoint cannot remember interactions");
  const scope = siteScope(query.site);
  if (!scope) return failure("UNSUPPORTED_FILTER", "query.site must be signalaf.com or a signalaf.com URL such as https://signalaf.com/contact; only the SignalAF public documentation corpus is available");
  if (prefer?.mode && prefer.mode !== "list") return failure("UNSUPPORTED_MODE", "Only list retrieval is supported; no generated summaries");
  if (prefer?.response_format && prefer.response_format !== "conversational_search") return failure("UNSUPPORTED_FORMAT", "Use conversational_search");
  const matches = await searchPublicDocuments(query.text, 5, { pathPrefix: scope.pathPrefix });
  if (!matches.length) return failure("NO_RESULTS", "No matching public reference documents");
  const results = matches.map((match) => ({ "@type": "TechArticle", "@id": match.uri,
    name: match.name, url: match.url, description: match.description, text: match.excerpt,
    grounding: { source: match.url },
  }));
  const metadata = { response_type: "answer", response_format: "conversational_search", version: "0.55" };
  if (!prefer?.streaming) return Response.json({ _meta: metadata, results }, { headers: { "Cache-Control": "no-store" } });
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: string, data: unknown) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      emit("start", { _meta: { ...metadata, streaming: true } });
      results.forEach((item, index) => emit("result", { index, item }));
      emit("complete", { _meta: metadata });
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}
