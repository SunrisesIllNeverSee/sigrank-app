import { SITE_ORIGIN } from "@/lib/seo";
import { PROVENANCE_LINES, TTEOP_VERSION_NOTE } from "@/lib/public-claims";

export function GET() {
  return new Response(`# SigRank MCP and CLI

SigRank measures AI operator usage and performance from token telemetry.

- [MCP documentation](${SITE_ORIGIN}/mcp)
- [Developer documentation](${SITE_ORIGIN}/developers)
- [Remote MCP server card](${SITE_ORIGIN}/api/mcp/server-card)
- [REST API schema](${SITE_ORIGIN}/openapi.json)
- [Authentication](${SITE_ORIGIN}/auth.md)
- [Methodology](${SITE_ORIGIN}/methodology)

The public remote MCP endpoint is ${SITE_ORIGIN}/api/mcp. Install the local CLI with npx sigrank. No credential is required for anonymous public benchmarking; enrolled-device signatures are required for snapshot publication.

## Where the numbers come from

${PROVENANCE_LINES}

## TTEOP identifiers

${TTEOP_VERSION_NOTE}
`, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}
