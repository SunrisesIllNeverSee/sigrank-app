import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { DOC_RESOURCES, readPublicDocument, searchPublicDocuments } from "./catalog";

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export function createDocumentationServer() {
  const server = new McpServer({ name: "signalaf-documentation", version: "1.0.0" }, {
    instructions: "Search and read maintained public SignalAF documentation. This server contains nine static public reference resources, including the developer guide and public contact routes. It does not access live operators, accounts, private files, or Exchange data. Search is lexical retrieval without AI generation. Use /api/mcp for live public product data and /api/exchange/mcp for Exchange operations.",
    capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
  });
  server.registerTool("search_documentation", {
    description: "Find public SigRank standard, metric, formula, methodology, platform, class, developer setup and contact documentation by words in a question. Returns at most seven excerpts with canonical source URLs; no live leaderboard or private content.",
    inputSchema: z.object({ query: z.string().trim().min(1).max(500).describe("Words or question to match in the nine public reference documents"), limit: z.number().int().min(1).max(7).default(5).describe("Maximum matching excerpts") }),
    annotations,
  }, async ({ query, limit }) => ({ content: [{ type: "text", text: JSON.stringify({ results: await searchPublicDocuments(query, limit) }) }] }));
  server.registerTool("read_documentation", {
    description: "Read one maintained public reference document using an exact sigrank:// URI returned by search_documentation or resources/list. Arbitrary URLs, local paths and live benchmark resources are unavailable.",
    inputSchema: z.object({ uri: z.enum(DOC_RESOURCES.map((resource) => resource.uri) as [string, ...string[]]).describe("Exact public reference URI from resources/list") }),
    annotations,
  }, async ({ uri }) => ({ content: [{ type: "text", text: JSON.stringify(await readPublicDocument(uri)) }] }));
  for (const resource of DOC_RESOURCES) {
    server.registerResource(resource.name, resource.uri, { description: resource.description, mimeType: resource.mimeType },
      async (uri) => (await readPublicDocument(uri.href)) ?? { contents: [] });
  }
  return server;
}
