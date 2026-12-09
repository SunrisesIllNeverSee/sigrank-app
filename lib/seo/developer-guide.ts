import { SITE_ORIGIN } from "@/lib/seo";

export const DEVELOPER_GUIDE = {
  title: "SignalAF Developer Portal — SigRank API",
  description: "Developer resources for SigRank SignalAF: REST API, OpenAPI schema, authentication, MCP server, Vercel integration, CLI quickstart, errors, rate limits, and versioning policy.",
  introduction: "SigRank SignalAF exposes public operator-benchmark data through a versioned REST API, an OpenAPI document, the official sigrank CLI, Model Context Protocol tools, and a Vercel-native deployment path. Public read endpoints do not require credentials. Protected writes use the authentication flow documented in auth.md.",
  quickstart: `# Read the public leaderboard
curl -s ${SITE_ORIGIN}/api/v1/leaderboard

# Inspect the API contract
curl -s ${SITE_ORIGIN}/openapi.json

# Connect the remote MCP server
# ${SITE_ORIGIN}/api/mcp

# Run the official CLI / local MCP server
npx sigrank`,
  resources: [
    ["OpenAPI 3.0", "/openapi.json", "Machine-readable REST API contract"],
    ["Authentication", "/auth.md", "Public reads and endpoint-specific credentials"],
    ["Agentic resource catalog", "/.well-known/ard.json", "REST and MCP discovery"],
    ["MCP server card", "/api/mcp/server-card", "Standard remote server metadata"],
    ["MCP server", "/mcp", "Model Context Protocol setup and tools"],
    ["SigRank for Vercel", "/vercel", "Deploy MCP, run the free diagnostic, and connect Agent Tools"],
    ["MCP manifest", "/.well-known/mcp.json", "Machine-readable MCP discovery"],
    ["Agent index", "/llms.txt", "When to use SignalAF and canonical resources"],
    ["Methodology", "/methodology", "Metric definitions and evidence boundary"],
    ["Public contribution guide", "https://github.com/SunrisesIllNeverSee/sigrank-app/blob/main/CONTRIBUTING.md", "Repository setup, checks, and coding-agent guidance"],
    ["SignalAF Documentation MCP", "/api/docs/mcp/server-card", "Read-only reference search and documentation resources"],
    ["Sandbox", "/sandbox", "Sandbox page: how to reach the synthetic, read-only test surface"],
    ["Synthetic sandbox example", "/api/sandbox/reference", "Read an isolated scoring example using invented data"],
  ],
  sections: [
    { id: "authentication", title: "Authentication", body: "Public leaderboard and operator reads are credential-free. User-authorized profile writes use Supabase session authentication; snapshots require enrolled-device signatures. Bulk corpus access can use an issued API key via x-api-key; there is currently no self-service key issuance UI. See auth.md." },
    { id: "errors", title: "Errors", body: "The REST contract documents RFC 9457 Problem Details and endpoint-specific JSON errors. Problem Details include an HTTP status, machine-readable code and human-readable detail. A recovery hint is included where available." },
    { id: "rate-limits", title: "Rate limits", body: "Public list reads use a 60-request, 60-second best-effort per-instance window. Responses expose RateLimit-Policy and RateLimit structured fields, with compatibility RateLimit-Limit, RateLimit-Remaining, and RateLimit-Reset fields. A 429 also includes Retry-After." },
    { id: "versioning", title: "Versioning and deprecation", body: "Stable REST endpoints are versioned in the URL, currently /api/v1. Breaking contract changes ship under a new major API path. When a v1 operation is scheduled for retirement, SignalAF will return a Deprecation header and an HTTP-date Sunset header on that operation, while the OpenAPI document and this page identify its replacement." },
    { id: "sandbox", title: "Sandbox", body: "Try the read-only synthetic scoring example at /sandbox (GET /api/sandbox/reference) or run npx sigrank with local data. There is no hosted write sandbox. Use synthetic data for integration tests and keep test writes off production." },
  ],
} as const;

export function developerGuideMarkdown() {
  return `---
title: ${DEVELOPER_GUIDE.title}
description: ${DEVELOPER_GUIDE.description}
canonical: ${SITE_ORIGIN}/developers
---

# ${DEVELOPER_GUIDE.title}

${DEVELOPER_GUIDE.introduction}

## Quickstart

\`\`\`sh
${DEVELOPER_GUIDE.quickstart}
\`\`\`

## Developer resources

${DEVELOPER_GUIDE.resources.map(([title, path, description]) => `- [${title}](${new URL(path, SITE_ORIGIN)}): ${description}`).join("\n")}

${DEVELOPER_GUIDE.sections.map(({ title, body }) => `## ${title}\n\n${body}`).join("\n\n")}
`;
}
