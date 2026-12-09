/**
 * app/.well-known/api-catalog/route.ts — API catalog for AI agents.
 *
 * Lists all public API endpoints so AI agents can discover and use them
 * without crawling the site. Follows the API catalog pattern from the
 * AEO plan.
 */

import { NextResponse } from "next/server";
import { SITE_ORIGIN } from "@/lib/seo";
import { REMOTE_TOOL_COUNT } from "@/lib/mcp/tools";

export const revalidate = 3600;

export async function GET(req?: Request) {
  const catalog = {
    name: "SigRank API",
    version: "1.0.0",
    baseUrl: `${SITE_ORIGIN}/api/v1`,
    description:
      "Public AI operator leaderboard and metrics. Listed public reads are anonymous and subject to applicable limits.",
    endpoints: [
      {
        path: "/api/v1/leaderboard",
        method: "GET",
        description: "Get the operator leaderboard with optional window/platform/limit filters",
        params: { window: "7d|30d|90d|all_time", limit: "number (default 25, max 2000; anonymous cap applies)", platform: "string" },
      },
      {
        path: "/api/v1/operators/:codename",
        method: "GET",
        description: "Get a single operator's profile, metrics, and rank",
      },
      {
        path: "/api/v1/operators/:codename/history",
        method: "GET",
        description: "Get an operator's rank history over time",
      },
      {
        path: "/api/v1/metrics/leaders",
        method: "GET",
        description: "Get ranked operators for a specified metric",
        params: { metric: "required: yield|leverage|velocity|snr|op_ratio" },
      },
      {
        path: "/api/v1/hall-of-signal",
        method: "GET",
        description: "Get all-time records and badge holders",
      },
      {
        path: "/api/v1/submissions",
        method: "GET",
        description: "Get ranked submissions from the public corpus, subject to list limits",
      },
      {
        path: "/api/v1/contact",
        method: "POST",
        description: "Send a contact message (public; IP rate limited; no idempotency guarantee)",
      },
      {
        path: "/api/v1/stats/compare-bump",
        method: "POST",
        description: "Increment the comparisons_ran site counter",
      },
      {
        path: "/api/v1/snapshots",
        method: "POST",
        description: "Submit token telemetry signed by an enrolled device. A browser session alone is insufficient.",
      },
      {
        path: "/api/v1/ingest-paste",
        method: "POST",
        description: "Score pasted token stats and append to review inbox (browser session required)",
      },
      {
        path: "/api/v1/ingest-parse",
        method: "POST",
        description: "Parse pasted telemetry text and extract token counts without persistence (no auth)",
      },
    ],
    mcp: {
      endpoint: `${SITE_ORIGIN}/api/mcp`,
      docs: `${SITE_ORIGIN}/mcp`,
      tools: REMOTE_TOOL_COUNT,
      install: "npx sigrank",
    },
    privacy: "Public benchmark metrics use token telemetry, not prompt content. See the SignalAF Privacy Policy for account and contact data.",
  };

  const linkset = [
    {
      anchor: `${SITE_ORIGIN}/.well-known/api-catalog`,
      item: [
        { href: `${SITE_ORIGIN}/api/v1/leaderboard` },
        { href: `${SITE_ORIGIN}/api/mcp` },
        { href: `${SITE_ORIGIN}/api/exchange/mcp` },
        { href: `${SITE_ORIGIN}/api/docs/mcp` },
      ],
    },
    {
      anchor: `${SITE_ORIGIN}/api/v1/leaderboard`,
      "service-desc": [{ href: `${SITE_ORIGIN}/openapi.json`, type: "application/json" }],
      "service-doc": [{ href: `${SITE_ORIGIN}/developers`, type: "text/html" }],
    },
    {
      anchor: `${SITE_ORIGIN}/api/mcp`,
      "service-desc": [{ href: `${SITE_ORIGIN}/api/mcp/server-card`, type: "application/json" }],
      "service-doc": [{ href: `${SITE_ORIGIN}/mcp`, type: "text/html" }],
    },
    {
      anchor: `${SITE_ORIGIN}/api/exchange/mcp`,
      "service-desc": [{ href: `${SITE_ORIGIN}/api/exchange/mcp/server-card`, type: "application/json" }],
      "service-doc": [{ href: `${SITE_ORIGIN}/exchange`, type: "text/html" }],
    },
    {
      anchor: `${SITE_ORIGIN}/api/docs/mcp`,
      "service-desc": [{ href: `${SITE_ORIGIN}/api/docs/mcp/server-card`, type: "application/json" }],
      "service-doc": [{ href: `${SITE_ORIGIN}/developers`, type: "text/html" }],
    },
  ];
  const preferences = (req?.headers.get("accept") ?? "").split(",").map((part) => {
    const [media, ...parameters] = part.trim().toLowerCase().split(";");
    const q = parameters.map((parameter) => parameter.trim()).find((parameter) => parameter.startsWith("q="));
    const quality = q ? Number(q.slice(2)) : 1;
    return { media: media.trim(), quality: Number.isFinite(quality) && quality >= 0 && quality <= 1 ? quality : 0 };
  });
  const quality = (media: string) => Math.max(0, ...preferences.filter((preference) => preference.media === media).map((preference) => preference.quality));
  const acceptsLinkset = quality("application/linkset+json") > 0 && quality("application/linkset+json") >= quality("application/json");
  return new NextResponse(JSON.stringify(acceptsLinkset ? { linkset } : { ...catalog, linkset }, null, 2), {
    headers: {
      "Content-Type": acceptsLinkset ? 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"' : "application/json",
      Vary: "Accept",
      "Cache-Control": "public, max-age=3600",
      Link: `<${SITE_ORIGIN}/.well-known/api-catalog>; rel="api-catalog"`,
    },
  });
}

/** RFC 9727 section 2 explicitly requires HEAD discovery via Link. */
export async function HEAD(req: Request) {
  const response = await GET(req);
  return new NextResponse(null, { status: response.status, headers: response.headers });
}
