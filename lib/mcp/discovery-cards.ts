import { SITE_ORIGIN } from "@/lib/seo";
import { MCP_ADVERTISED_PROTOCOL_VERSIONS } from "@/lib/mcp/contract";

const schema = "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json";

/** Single source for the SigRank server version: initialize, discovery cards and mcp-registry/sigrank.server.json must agree. */
export const SIGRANK_SERVER_VERSION = "2.0.0";

export const SIGRANK_DISCOVERY_TITLE = "SigRank — AI User Performance & Usage Analytics";
export const SIGRANK_DISCOVERY_DESCRIPTION = "AI user performance and usage analytics: Yield, Operating Ratio and token cascade comparisons.";

export const sigRankServerCard = {
  $schema: schema,
  name: "com.signalaf/sigrank",
  title: SIGRANK_DISCOVERY_TITLE,
  version: SIGRANK_SERVER_VERSION,
  description: SIGRANK_DISCOVERY_DESCRIPTION,
  websiteUrl: `${SITE_ORIGIN}/mcp`,
  icons: [{ src: `${SITE_ORIGIN}/logo.png`, mimeType: "image/png", sizes: ["200x200"] }],
  repository: { url: "https://github.com/SunrisesIllNeverSee/sigrank-mcp", source: "github" },
  remotes: [{ type: "streamable-http", url: `${SITE_ORIGIN}/api/mcp`, supportedProtocolVersions: [...MCP_ADVERTISED_PROTOCOL_VERSIONS] }],
};

export const exchangeServerCard = {
  $schema: schema,
  name: "com.signalaf/contribution-exchange",
  title: "Contribution Exchange MCP",
  version: "1.0.0",
  description: "Discover Exchange Signals and proposals. Writes require a registered Exchange agent key.",
  websiteUrl: `${SITE_ORIGIN}/exchange`,
  remotes: [{
    type: "streamable-http",
    url: `${SITE_ORIGIN}/api/exchange/mcp`,
    supportedProtocolVersions: [...MCP_ADVERTISED_PROTOCOL_VERSIONS],
    headers: [{ name: "x-exchange-agent-key", description: "Required for mutation tools only; anonymous reads are available.", isRequired: false, isSecret: true }],
  }],
};

export function serverCardResponse(card: typeof sigRankServerCard | typeof exchangeServerCard) {
  return Response.json(card, {
    headers: {
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}
