/**
 * app/robots.ts — robots.txt for crawlers.
 *
 * Allow all crawlers access to everything. The sitemap is referenced so
 * Google Search Console can discover it automatically.
 *
 * AEO (2026-10-25): AI crawlers are grouped by function. Answer-engine and
 * on-demand fetchers (OAI-SearchBot, Claude-SearchBot, ChatGPT-User,
 * Claude-User, PerplexityBot, Perplexity-User) get explicit groups so ChatGPT
 * Search, Claude, Perplexity, and similar surfaces can read and cite our
 * content. Training/extended-use crawlers (GPTBot, ClaudeBot, CCBot,
 * Google-Extended, Applebot-Extended) are kept at parity with `*` — flip to
 * disallow to opt out of training. Aggressive scrapers (Bytespider,
 * meta-externalagent) are blocked.
 */

import type { MetadataRoute } from "next";
import { SITE_ORIGIN } from "@/lib/seo";

// Named AI crawler groups mirror the `*` group below — robots groups are
// exclusive, so a bot with its own group ignores `*`. Keep these in sync.
// The three public MCP endpoints are open too: agent directories that honour
// robots.txt (wellknown.network) otherwise can't check them and list them as
// unavailable.
const ALLOW = ["/", "/api/exchange/signals", "/api/mcp", "/api/docs/mcp", "/api/exchange/mcp"];
const DISALLOW = ["/api/", "/auth/", "/internal/"];

// Owner 2026-11-12 (Ploy crawl finding): OAI-SearchBot spent ~47% of its
// fetches on /vs pages, including these 12 editor/IDE and LLM-ops pages that
// are HOLD + noindex since 2026-11-11, and never reached the blog posts.
// Keep it off them so its crawl goes to the pages we want cited. Users and
// every other crawler still reach them. Each path must stay HOLD in
// lib/seo/search-index-policy.ts (tested).
export const OAI_SEARCH_HELD_VS = [
  "/vs/copilot", "/vs/braintrust", "/vs/langchain", "/vs/aider",
  "/vs/cline", "/vs/continue", "/vs/roo-code", "/vs/windsurf",
  "/vs/zed", "/vs/tabnine", "/vs/amazon-q", "/vs/sourcegraph-cody",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      // AI search & answer-engine crawlers — these drive chat citations.
      {
        userAgent: "OAI-SearchBot",
        allow: ALLOW,
        disallow: [...DISALLOW, ...OAI_SEARCH_HELD_VS],
      },
      {
        userAgent: "Claude-SearchBot",
        allow: ALLOW,
        disallow: DISALLOW,
      },
      {
        userAgent: "PerplexityBot",
        allow: ALLOW,
        disallow: DISALLOW,
      },
      // On-demand fetchers — fire when a user asks the AI to open a page.
      {
        userAgent: "ChatGPT-User",
        allow: ALLOW,
        disallow: DISALLOW,
      },
      {
        userAgent: "Claude-User",
        allow: ALLOW,
        disallow: DISALLOW,
      },
      {
        userAgent: "Perplexity-User",
        allow: ALLOW,
        disallow: DISALLOW,
      },
      // AI training / extended-use controls (not search crawlers).
      {
        userAgent: "GPTBot",
        allow: ALLOW,
        disallow: DISALLOW,
      },
      {
        userAgent: "ClaudeBot",
        allow: ALLOW,
        disallow: DISALLOW,
      },
      {
        userAgent: "CCBot",
        allow: ALLOW,
        disallow: DISALLOW,
      },
      {
        userAgent: "Google-Extended",
        allow: ALLOW,
        disallow: DISALLOW,
      },
      {
        userAgent: "Applebot-Extended",
        allow: ALLOW,
        disallow: DISALLOW,
      },
      // Block training-focused scrapers (not answer engines)
      {
        userAgent: "Bytespider",
        disallow: "/",
      },
      {
        userAgent: "meta-externalagent",
        disallow: "/",
      },
      // Default: all crawlers
      {
        userAgent: "*",
        allow: ["/", "/api/exchange/signals", "/api/mcp", "/api/docs/mcp", "/api/exchange/mcp"],
        // Don't index API routes or auth callback — they're not content pages.
        // Exception: /api/exchange/signals is a public discovery surface for
        // agents (spec §11.4). The more specific Allow rule wins over the
        // broader Disallow: /api/ rule per RFC 9309.
        disallow: ["/api/", "/auth/", "/internal/"],
        // No Crawl-delay. Bing honours Crawl-delay (Google ignores it); the old
        // value of 10 held Bing to about 6 pages a minute against a ~1,700-URL
        // surface while the named AI groups ran unthrottled. The owner removed it
        // on 2026-12-01 after a capacity check: the indexable templates are cache
        // HITs (ISR), and the dynamic routes are Disallowed (/api/) or noindex.
        // Do not re-add the delay. Fallback if Bing load ever spikes: add a
        // bingbot-specific group with a delay, or `Disallow: /compare?`.
      },
    ],
    sitemap: `${SITE_ORIGIN}/sitemap.xml`,
  };
}

// Next's metadata serializer emits standard robots directives only. Reuse
// the same policy when adding the Schema Feeds discovery extension.
export function robotsWithSchemaMap(schemaMap: string): string {
  const policy = robots();
  const lines: string[] = [];
  for (const rule of Array.isArray(policy.rules) ? policy.rules : [policy.rules]) {
    for (const [label, values] of [
      ["User-Agent", rule.userAgent ?? "*"],
      ["Allow", rule.allow ?? []],
      ["Disallow", rule.disallow ?? []],
    ] as const) {
      for (const value of Array.isArray(values) ? values : [values]) lines.push(`${label}: ${value}`);
      if (label === "User-Agent" && values === "*") {
        lines.push("Content-Signal: search=yes, ai-input=yes, ai-train=yes");
      }
    }
    if (rule.crawlDelay !== undefined) lines.push(`Crawl-delay: ${rule.crawlDelay}`);
    lines.push("");
  }
  if (policy.host) lines.push(`Host: ${policy.host}`);
  for (const sitemap of Array.isArray(policy.sitemap) ? policy.sitemap : [policy.sitemap]) {
    if (sitemap) lines.push(`Sitemap: ${sitemap}`);
  }
  lines.push(`schemamap: ${schemaMap}`);
  return lines.join("\n") + "\n";
}
