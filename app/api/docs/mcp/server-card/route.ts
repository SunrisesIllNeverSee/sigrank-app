import { SITE_ORIGIN } from "@/lib/seo";

export const revalidate = 3600;

export function GET() {
  return Response.json({
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name: "com.signalaf/documentation",
    title: "SignalAF Documentation MCP",
    version: "1.0.0",
    description: "Search maintained public SigRank Standard and measurement documentation.",
    websiteUrl: `${SITE_ORIGIN}/developers`,
    remotes: [{ type: "streamable-http", url: `${SITE_ORIGIN}/api/docs/mcp` }],
  }, { headers: { "Cache-Control": "public, max-age=3600" } });
}
