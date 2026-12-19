/**
 * lib/seo/sitemap-entries.ts — pure sitemap entry builders.
 *
 * Extracted from app/sitemap.ts so the emitted URL set is exercised directly
 * by __tests__/seo/indexing-policy.test.mjs (behavioral assertions, not
 * source-regex mirrors) and by scripts/validate-sitemap.mjs offline mode.
 * Dependency-free on purpose — tests import this module by relative path.
 */

import type { MetadataRoute } from "next";
import {
  operatorSitemapEntry,
  type SearchIndexableOperator,
} from "./indexing-policy.ts";
import { isSitemapMember } from "./search-index-policy.ts";

export interface StaticRouteEntry {
  path: string;
  priority: number;
  changeFrequency: MetadataRoute.Sitemap[number]["changeFrequency"];
  lastModified?: Date;
}

/** Static + board-window entries after manifest gating (promoted class and
 *  not googlebot-noindex: see isSitemapMember). */
export function staticSitemapEntries(
  staticRoutes: StaticRouteEntry[],
  boardSlugs: string[],
  origin: string,
): MetadataRoute.Sitemap {
  const staticEntries = staticRoutes
    .filter((r) => isSitemapMember(r.path))
    .map((r) => ({
      url: `${origin}${r.path}`,
      lastModified: r.lastModified,
      changeFrequency: r.changeFrequency,
      priority: r.priority,
    }));

  const boardEntries = boardSlugs
    .filter((slug) => isSitemapMember(`/board/${slug}`))
    .map((slug) => ({
      url: `${origin}/board/${slug}`,
      changeFrequency: "hourly" as const,
      priority: 0.9,
    }));

  return [...staticEntries, ...boardEntries];
}

/** Operator profile entries through the shared indexing policy. */
export function operatorSitemapEntries(
  rows: (SearchIndexableOperator & { codename: string; has_metric_snapshot: boolean })[],
  origin: string,
): MetadataRoute.Sitemap {
  return rows
    .map((r) => operatorSitemapEntry(r, r.has_metric_snapshot, origin))
    .filter((e): e is NonNullable<typeof e> => e !== null);
}

/** Static routes (manually maintained — add new static pages here). */
// Thin pages kept live and indexable-by-meta but deliberately NOT submitted
// (SEO crawl-focus, 2026-11-30): /live, /tools, /upsilon,
// /exchange/signals, /articles. Do not re-add without content depth.
export const STATIC_ROUTES: StaticRouteEntry[] = [
  { path: "/", priority: 1.0, changeFrequency: "daily" },
  { path: "/sigrank", priority: 0.8, changeFrequency: "daily" },
  // /board/all is emitted once via BOARD_WINDOWS below — do not re-add here.
  { path: "/score", priority: 0.9, changeFrequency: "daily" },
  { path: "/claude-code-usage", priority: 0.8, changeFrequency: "weekly", lastModified: new Date("2026-11-12T00:00:00Z") },
  { path: "/codex-usage", priority: 0.8, changeFrequency: "weekly", lastModified: new Date("2026-11-12T00:00:00Z") },
  { path: "/gemini-cli-usage", priority: 0.8, changeFrequency: "weekly", lastModified: new Date("2026-12-09T00:00:00Z") },
  { path: "/hall", priority: 0.8, changeFrequency: "daily" },
  { path: "/hall/badges", priority: 0.6, changeFrequency: "weekly" },
  { path: "/fieldhub", priority: 0.8, changeFrequency: "daily" },
  { path: "/field", priority: 0.8, changeFrequency: "daily" },
  { path: "/blog", priority: 0.8, changeFrequency: "weekly" },
  // lastModified on the six content/blog posts is each post's own frontmatter
  // date (`modified`, else `timestamp`), the same value the page prints as
  // dateModified. __tests__/seo/recovery-index.test.mjs checks them against the
  // files, so a revised post must update its date here too. No other page gets
  // a lastModified unless it has a real source date like this.
  { path: "/blog/the-operator-explains-95-percent-of-the-difference", priority: 0.9, changeFrequency: "weekly", lastModified: new Date("2026-11-05T18:10:00Z") },
  { path: "/blog/volume-isnt-yield", priority: 0.9, changeFrequency: "weekly", lastModified: new Date("2026-11-23T00:00:00Z") },
  { path: "/blog/the-human-in-the-loop-is-unmeasured", priority: 0.9, changeFrequency: "weekly", lastModified: new Date("2026-08-12T00:00:00Z") },
  { path: "/blog/sigrank-dashboards", priority: 0.8, changeFrequency: "weekly", lastModified: new Date("2026-11-23T00:00:00Z") },
  { path: "/blog/the-three-modes-behind-the-ai-operator-board", priority: 0.8, changeFrequency: "weekly", lastModified: new Date("2026-10-05T10:00:00Z") },
  { path: "/blog/a-tour-of-the-new-signalaf", priority: 0.8, changeFrequency: "weekly", lastModified: new Date("2026-10-21T00:00:00Z") },
  { path: "/methodology", priority: 0.8, changeFrequency: "daily" },
  { path: "/standard", priority: 0.9, changeFrequency: "weekly" },
  {
    path: "/standard/open-vs-proprietary",
    priority: 0.8,
    changeFrequency: "monthly",
  },
  { path: "/science", priority: 0.7, changeFrequency: "monthly" },
  { path: "/research", priority: 0.8, changeFrequency: "monthly" },
  { path: "/compare", priority: 0.7, changeFrequency: "weekly" },
  { path: "/referee", priority: 0.6, changeFrequency: "monthly" }, // static page served by a next.config.ts rewrite to /referee-app/index.html
  { path: "/mcp", priority: 0.8, changeFrequency: "weekly" },
  { path: "/plugin", priority: 0.7, changeFrequency: "weekly" },
  { path: "/wiki", priority: 0.7, changeFrequency: "weekly" },
  { path: "/wiki/local-agent", priority: 0.6, changeFrequency: "monthly" },
  {
    path: "/wiki/measured-alongside",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/wiki/methodology-refinement",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  { path: "/wiki/signal-drift", priority: 0.6, changeFrequency: "monthly" },
  { path: "/wiki/four-degrees", priority: 0.6, changeFrequency: "monthly" },
  { path: "/wiki/verification", priority: 0.6, changeFrequency: "monthly" },
  // ── Evidence Layer wiki pages (Phase 4 ecosystem split) ──────────────────
  // Measurement category
  { path: "/wiki/measurement/operator", priority: 0.6, changeFrequency: "monthly" },
  { path: "/wiki/measurement/system", priority: 0.6, changeFrequency: "monthly" },
  { path: "/wiki/measurement/operator-system-dyad", priority: 0.6, changeFrequency: "monthly" },
  { path: "/wiki/measurement/composition", priority: 0.6, changeFrequency: "monthly" },
  { path: "/wiki/measurement/trajectory", priority: 0.6, changeFrequency: "monthly" },
  { path: "/wiki/measurement/cohort", priority: 0.6, changeFrequency: "monthly" },
  { path: "/wiki/measurement/reference-field", priority: 0.6, changeFrequency: "monthly" },
  // Metrics category
  // System Tests category
  { path: "/wiki/tests/lineage", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/tests/compression", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/tests/purpose-coherence", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/tests/modularity", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/tests/verifiability", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/tests/recursive-self-evaluation", priority: 0.5, changeFrequency: "monthly" },
  // Validation category
  { path: "/wiki/validation/test-retest", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/validation/operator-separability", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/validation/operator-system-interaction", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/validation/transportability", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/validation/task-conditioning", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/validation/convergent-validity", priority: 0.5, changeFrequency: "monthly" },
  // Governance category
  { path: "/wiki/governance/alignment-vs-governance", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/governance/persistent-governing-state", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/governance/execution-layer-governance", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/governance/lineage-preservation", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/governance/abstention", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/governance/re-grounding", priority: 0.5, changeFrequency: "monthly" },
  // Commitment Theory category
  { path: "/wiki/ct/commitment", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/ct/conservation", priority: 0.6, changeFrequency: "monthly" },
  { path: "/wiki/ct/transformation", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/ct/resonance", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/ct/semantic-entropy", priority: 0.5, changeFrequency: "monthly" },
  { path: "/wiki/ct/blackhole-law", priority: 0.5, changeFrequency: "monthly" },
  { path: "/faq", priority: 0.6, changeFrequency: "monthly" },
  { path: "/about", priority: 0.5, changeFrequency: "monthly" },
  { path: "/developers", priority: 0.8, changeFrequency: "weekly" },
  { path: "/vercel", priority: 0.8, changeFrequency: "weekly" },
  { path: "/support", priority: 0.5, changeFrequency: "monthly" },
  { path: "/contact", priority: 0.5, changeFrequency: "monthly" },
  { path: "/eula", priority: 0.4, changeFrequency: "monthly" },
  { path: "/docs/integrations/vercel", priority: 0.8, changeFrequency: "weekly" },
  { path: "/pricing", priority: 0.7, changeFrequency: "monthly" },
  // Machine-readable files (openapi.json, auth.md, llms.txt, llms-full.txt) are
  // excluded from the sitemap — they are not HTML pages, have no canonical, and
  // llms.txt/llms-full.txt have x-robots-tag: noindex. Including them causes
  // "Excluded by noindex tag" and "Duplicate without user-selected canonical"
  // errors in Google Search Console.
  { path: "/upgrade", priority: 0.4, changeFrequency: "monthly" },
  // /login removed from sitemap — utility page, not index-worthy (P8)

  // ── Core public pages (2026-09-04 audit — were missing from sitemap) ──────
  { path: "/learn", priority: 0.7, changeFrequency: "weekly" },
  // /marketplace removed — page serves noindex,nofollow; sitemap must not
  // advertise non-indexable URLs (SEARCH-RECOVERY closeout).
  { path: "/platforms", priority: 0.6, changeFrequency: "monthly" },
  { path: "/privacy", priority: 0.3, changeFrequency: "yearly" },
  { path: "/score/paste", priority: 0.7, changeFrequency: "weekly" },
  { path: "/share/mcp", priority: 0.5, changeFrequency: "weekly" },
  // /vercel/config removed — page serves noindex,nofollow (utility surface).

  // ── Contribution Exchange pages ──────────────────────────────────────────
  { path: "/exchange", priority: 0.7, changeFrequency: "weekly" },
  { path: "/contribution-exchange", priority: 0.6, changeFrequency: "monthly" },
  { path: "/exchange/propose", priority: 0.6, changeFrequency: "weekly" },
  { path: "/exchange/rules-of-engagement", priority: 0.5, changeFrequency: "monthly" },
  { path: "/agents.md", priority: 0.5, changeFrequency: "weekly" },

  // ── SEO content pages (2026-07-07) ──────────────────────────────────────
  // Topic-hub index pages — hub priority 0.8 (higher than children)
  { path: "/metrics", priority: 0.8, changeFrequency: "weekly" },
  { path: "/vs", priority: 0.8, changeFrequency: "weekly" },
  { path: "/guides", priority: 0.8, changeFrequency: "weekly" },
  { path: "/alternatives", priority: 0.8, changeFrequency: "weekly" },

  // Comparison pages — commercial intent
  { path: "/vs/ccusage", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/vals-ai", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/lmsys-arena", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/cursor", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/copilot", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/braintrust", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/langchain", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/langfuse", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/clawdboard", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/costhawk", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/mytokentracker", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/tokenrank", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/tokentracker", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/tokscale", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/wakatime", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/aider", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/cline", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/continue", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/roo-code", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/windsurf", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/zed", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/tabnine", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/amazon-q", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/sourcegraph-cody", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/swe-bench", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/chatbot-arena", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/ai-productivity-dashboards", priority: 0.7, changeFrequency: "monthly" },
  // Competitor /vs/ pages (2026-08-27 batch — token tracker & leaderboard competitors)
  { path: "/vs/viberank", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/tokenmaxxer", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/whoburnedmore", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/aiusage", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/ccburn", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/ccflare", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/ccstatusline", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/token-forest", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/sessionwatcher", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/omnara", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/sculptor", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/vibe-island", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/notch-pilot", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/opcode", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/lineman", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/codeburn", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/claudecount", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/ccgather", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/clauderank", priority: 0.7, changeFrequency: "monthly" },
  // Ecosystem neighbors (2026-09-26 batch — verified live)
  { path: "/vs/ccrank", priority: 0.8, changeFrequency: "monthly" },
  { path: "/vs/tokenmaxxing", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/straude", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/ccclub", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/ccwarriors", priority: 0.7, changeFrequency: "monthly" },
  { path: "/vs/devburn", priority: 0.7, changeFrequency: "monthly" },

  // Alternatives / listicle pages — commercial intent
  {
    path: "/alternatives/ai-coding-metrics",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/ccusage-alternatives",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/ai-benchmarking-tools",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/token-tracking-tools",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/ai-coding-efficiency-tools",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/claude-code-usage-tools",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/cursor-ai-metrics-tools",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/ai-operator-ranking-tools",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/token-cost-tracking-tools",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/ai-coding-benchmark-platforms",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/ai-coding-roi-tools",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/alternatives/mcp-ai-developer-tools",
    priority: 0.7,
    changeFrequency: "monthly",
  },

  // Guide pages — educational intent
  {
    path: "/guides/how-to-measure-ai-coding-efficiency",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/guides/how-to-track-token-cascade",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/guides/how-to-improve-your-yield",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/guides/how-to-benchmark-ai-coding-workflow",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/guides/how-to-reduce-token-waste",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/guides/how-to-compare-ai-operators",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/guides/how-to-read-your-cascade",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/guides/cache-write-convergence",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/guides/llm-token-usage-spike-alerts",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/guides/best-ai-tools-2026",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/guides/ai-rating",
    priority: 0.6,
    changeFrequency: "monthly",
  },

  // Metric definition pages — definitional intent
  { path: "/metrics/yield-cascade", priority: 0.6, changeFrequency: "monthly" },
  // /metrics/compression-ratio and the 8 /wiki/metrics/* pages → 308 into /metrics
  // or the matching /metrics/* page (2026-11 metrics consolidation). Never sitemap members.
  {
    path: "/metrics/signal-to-noise-ratio",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/metrics/efficiency",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/metrics/cache-hit-rate",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  { path: "/metrics/leverage", priority: 0.6, changeFrequency: "monthly" },
  { path: "/metrics/velocity", priority: 0.6, changeFrequency: "monthly" },

  // Tool / calculator pages — tool intent
  {
    path: "/tools/yield-calculator",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/tools/cascade-comparator",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/tools/operator-class-checker",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/tools/token-waste-calculator",
    priority: 0.7,
    changeFrequency: "monthly",
  },

  // Topic hub pages — category intent
  { path: "/token-telemetry", priority: 0.6, changeFrequency: "monthly" },
  // /ai-coding-metrics, /operator-performance, /ai-benchmarking → 308 to /ai-operator-scoring;
  // /cascade-analysis → 308 to /token-cascade (2026-11 spam-update consolidation). Never sitemap members.
  { path: "/token-cascade", priority: 0.7, changeFrequency: "monthly" },
  { path: "/ai-operator-scoring", priority: 0.6, changeFrequency: "monthly", lastModified: new Date("2026-09-07T23:35:51Z") },
  // /ai-operator-benchmark removed from sitemap — 308-redirects to /ai-operator-scoring (P8)
  // /token-efficiency removed from sitemap — 308-redirects to /metrics/yield-cascade (P8)
  { path: "/privacy-preserving-ai-telemetry", priority: 0.8, changeFrequency: "monthly" },
  // /ai-coding-analytics removed from sitemap — 308-redirects to /ai-operator-scoring (P8)

  // AI evaluation topic pages — from content brief (2026-09-15)
  { path: "/ai-evaluation", priority: 0.8, changeFrequency: "monthly" },
  { path: "/ai-evaluation-tools", priority: 0.7, changeFrequency: "monthly" },
  { path: "/best-ai-evaluation-tools-for-production", priority: 0.8, changeFrequency: "monthly" },
  { path: "/ai-evaluation-frameworks", priority: 0.7, changeFrequency: "monthly" },
  { path: "/ai-agent-evaluation", priority: 0.8, changeFrequency: "monthly" },
  { path: "/ai-evaluator", priority: 0.7, changeFrequency: "monthly" },
  { path: "/ai-evaluation-platform", priority: 0.7, changeFrequency: "monthly" },
  { path: "/evaluating-ai", priority: 0.6, changeFrequency: "monthly" },
  { path: "/ai-evaluation-news", priority: 0.7, changeFrequency: "weekly" },
  { path: "/ai-compliance-standards", priority: 0.7, changeFrequency: "monthly" },
  { path: "/ai-model-evaluation", priority: 0.7, changeFrequency: "monthly" },
  { path: "/confirmation-hacking-ai-evaluation", priority: 0.8, changeFrequency: "monthly" },
  { path: "/ai-model-safety-evaluation-benchmark-continuous-testing", priority: 0.7, changeFrequency: "monthly" },

  // Blog pages — content marketing
  {
    path: "/blog/best-ai-coding-tools-2026",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/how-to-benchmark-ai-coding-workflow",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/how-sigrank-measures-operator-efficiency",
    priority: 0.5,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/token-cascade-vs-raw-token-consumption",
    priority: 0.5,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/why-yield-beats-tokenmaxxing",
    priority: 0.5,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/ai-power-user-benchmarking",
    priority: 0.5,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/the-tool-is-the-person",
    priority: 0.6,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/how-to-answer-best-ai-user",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/best-ai-coding-metrics-for-engineering-managers",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/best-ai-coding-efficiency-tools-for-solo-developers",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/best-token-tracking-for-claude-code-power-users",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/best-ai-coding-benchmarking-for-agencies",
    priority: 0.7,
    changeFrequency: "monthly",
  },
  {
    path: "/blog/best-ai-operator-scoring-for-teams",
    priority: 0.7,
    changeFrequency: "monthly",
  },
];
