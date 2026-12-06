import { SITE_ORIGIN } from "@/lib/seo";

export const NOT_FOUND_RECOVERY = `# SignalAF 404 recovery

- Sitemap: ${SITE_ORIGIN}/sitemap.xml
- Agent index: ${SITE_ORIGIN}/llms.txt
- Developer portal: ${SITE_ORIGIN}/developers
- OpenAPI: ${SITE_ORIGIN}/openapi.json
- Documentation: ${SITE_ORIGIN}/wiki
- MCP: ${SITE_ORIGIN}/.well-known/mcp.json
`;
