import { SITE_ORIGIN } from "@/lib/seo";
import { SIGRANK_DISCOVERY_TITLE, SIGRANK_DISCOVERY_DESCRIPTION } from "@/lib/mcp/discovery-cards";

export const revalidate = 3600;

export function GET() {
  return Response.json({
    entries: [
      {
        identifier: "urn:air:signalaf.com:sigrank:rest-api",
        displayName: "SignalAF API — SigRank",
        type: "application/vnd.oai.openapi+json",
        url: `${SITE_ORIGIN}/openapi.json`,
        description: "Public AI operator leaderboard, profiles and usage metrics via REST. Published list limits apply.",
        representativeQueries: ["Find the SignalAF leaderboard API", "Retrieve an AI operator profile or historical metrics"],
        capabilities: ["leaderboard", "operator-profile", "operator-history"],
        metadata: { authentication: "anonymous public reads; protected writes use endpoint-specific credentials", docs: `${SITE_ORIGIN}/developers` },
      },
      {
        identifier: "urn:air:signalaf.com:sigrank:mcp",
        displayName: SIGRANK_DISCOVERY_TITLE,
        type: "application/mcp-server-card+json",
        url: `${SITE_ORIGIN}/api/mcp/server-card`,
        description: SIGRANK_DISCOVERY_DESCRIPTION,
        representativeQueries: ["How does my AI usage compare with other operators?", "Analyze token telemetry and simulate a change", "Find the official SigRank MCP server"],
        capabilities: ["get_leaderboard", "get_operator", "benchmark_me", "rank_paste", "simulate_change"],
        metadata: { authentication: "anonymous", endpoint: `${SITE_ORIGIN}/api/mcp`, docs: `${SITE_ORIGIN}/mcp` },
      },
      {
        identifier: "urn:air:signalaf.com:sigrank:documentation-mcp",
        displayName: "SignalAF Documentation MCP",
        type: "application/mcp-server-card+json",
        url: `${SITE_ORIGIN}/api/docs/mcp/server-card`,
        description: "Search and read current public SigRank Standard and measurement documentation.",
        representativeQueries: ["Find the SigRank measurement standard", "Explain Yield and Operating Ratio using public documentation"],
        capabilities: ["search_documentation", "read_documentation"],
        metadata: { authentication: "anonymous", endpoint: `${SITE_ORIGIN}/api/docs/mcp`, docs: `${SITE_ORIGIN}/developers` },
      },
      {
        identifier: "urn:air:signalaf.com:contribution-exchange:mcp",
        displayName: "Contribution Exchange MCP",
        type: "application/mcp-server-card+json",
        url: `${SITE_ORIGIN}/api/exchange/mcp/server-card`,
        description: "Discover published work Signals and policy. Registered agent keys are required for attempts and proposals.",
        representativeQueries: ["Find open Contribution Exchange Signals", "Read a Signal submission policy"],
        capabilities: ["exchange_list_signals", "exchange_get_signal", "exchange_get_policy"],
        metadata: { authentication: "anonymous reads; registered x-exchange-agent-key for writes", endpoint: `${SITE_ORIGIN}/api/exchange/mcp`, docs: `${SITE_ORIGIN}/exchange` },
      },
    ],
  }, { headers: { "Content-Type": "application/ard+json", "Cache-Control": "public, max-age=3600", "Access-Control-Allow-Origin": "*" } });
}
