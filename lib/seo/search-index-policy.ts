/**
 * lib/seo/search-index-policy.ts — static-route sitemap classification manifest
 * (SEARCH-RECOVERY Phase 2, addendum §F).
 *
 * Separates "the page exists" from "we actively propose it to Google."
 * This manifest is the source of truth for static sitemap membership.
 *
 * Classes:
 *   CORE      — primary SignalAF product/research/search-authority pages.
 *               Sitemap candidates; the recovery cohort lives here.
 *   SUPPORTED — distinct pages with independent user intent + defensible value.
 *               Sitemap candidates.
 *   HOLD      — page stays live but is not promoted via sitemap while its
 *               independent value/overlap is assessed. Sitemap omission ≠
 *               noindex — HOLD pages keep serving index,follow.
 *   UTILITY   — not intended to rank (auth/config/share/legal/form surfaces).
 *               Excluded from sitemap; noindex only where needed.
 *   REDIRECT  — legacy route; must never appear in the sitemap.
 *
 * Operator profile URLs (/user/*) are governed separately by
 * lib/seo/indexing-policy.ts — they never appear here.
 */

export type RouteClass = "CORE" | "SUPPORTED" | "HOLD" | "UTILITY" | "REDIRECT";

export const ROUTE_CLASSES: Record<string, RouteClass> = {
  // ── CORE — product/research/search authority ────────────────────────────
  "/": "CORE",
  "/methodology": "CORE",
  "/science": "CORE",
  "/research": "CORE",
  "/wiki": "CORE",
  "/token-telemetry": "CORE",
  "/score": "CORE",
  "/hall": "CORE",
  "/hall/badges": "SUPPORTED", // badge + achievement index (redesign, linked from /hall + profiles)
  "/compare": "CORE",
  "/field": "CORE",
  "/live": "CORE",
  "/upsilon": "CORE",
  "/standard": "CORE",
  "/mcp": "CORE",
  "/plugin": "CORE",
  "/token-cascade": "CORE",
  "/pricing": "CORE",
  "/ai-operator-scoring": "CORE",
  "/claude-code-usage": "CORE", // usage pages batch (Nov 2026): claude code usage/cost/limits
  "/codex-usage": "CORE", // usage pages batch (Nov 2026): codex usage/limits/cost
  "/gemini-cli-usage": "CORE", // search buildout (Dec 2026): gemini cli usage / token usage

  // ── Board windows (emitted via BOARD_WINDOWS, classified here) ──────────
  "/board/all": "CORE",
  "/board/7d": "SUPPORTED",
  "/board/30d": "SUPPORTED",
  "/board/90d": "SUPPORTED",
  "/board/off": "REDIRECT", // 307 → /board/all; never in sitemap
  "/board/history": "HOLD", // frozen July 31, 2026 archive; sitemap promotion is an owner call

  // ── Topic hubs + company/product surfaces ───────────────────────────────
  "/metrics": "SUPPORTED",
  "/vs": "SUPPORTED",
  "/guides": "SUPPORTED",
  "/tools": "SUPPORTED",
  "/alternatives": "SUPPORTED",
  "/blog": "SUPPORTED",
  "/articles": "SUPPORTED", // publications index (frontmatter type: article) — sibling of /blog
  "/about": "SUPPORTED",
  "/sigrank": "SUPPORTED",
  "/contact": "SUPPORTED",
  "/support": "SUPPORTED",
  "/faq": "SUPPORTED",
  "/learn": "SUPPORTED",
  "/developers": "SUPPORTED",
  "/sandbox": "SUPPORTED",
  "/referee": "SUPPORTED", // Interactive AI Referee landing page (#574); static HTML via rewrite, canonical tag set
  "/fieldhub": "CORE", // primary-nav "Field" since the redesign; `fieldhub-page` flag fails open on page + nav (404 only on an explicit off) — promoted 2026-10-22 search closeout
  "/platforms": "SUPPORTED",
  "/standard/open-vs-proprietary": "SUPPORTED",
  "/privacy-preserving-ai-telemetry": "SUPPORTED",
  "/docs/integrations/vercel": "SUPPORTED",
  "/exchange": "SUPPORTED",
  "/exchange/signals": "SUPPORTED",
  "/exchange/rules-of-engagement": "SUPPORTED",
  "/contribution-exchange": "SUPPORTED",

  // ── Metric definitions (definitional intent; 3 are sentinel-backed) ─────
  "/metrics/yield-cascade": "SUPPORTED",
  "/metrics/signal-to-noise-ratio": "SUPPORTED",
  "/metrics/efficiency": "SUPPORTED",
  "/metrics/cache-hit-rate": "SUPPORTED",
  "/metrics/leverage": "SUPPORTED",
  "/metrics/velocity": "SUPPORTED",

  // ── Tools (tool intent; 2 are sentinel-backed) ──────────────────────────
  "/tools/yield-calculator": "SUPPORTED",
  "/tools/cascade-comparator": "SUPPORTED",
  "/tools/operator-class-checker": "SUPPORTED",
  "/tools/token-waste-calculator": "SUPPORTED",

  // ── Guides (educational intent; 1 sentinel-backed) ─────────────────────
  "/guides/how-to-measure-ai-coding-efficiency": "SUPPORTED",
  "/guides/how-to-track-token-cascade": "SUPPORTED",
  "/guides/how-to-improve-your-yield": "SUPPORTED",
  "/guides/how-to-benchmark-ai-coding-workflow": "SUPPORTED",
  "/guides/how-to-reduce-token-waste": "SUPPORTED",
  "/guides/how-to-compare-ai-operators": "SUPPORTED",
  "/guides/how-to-read-your-cascade": "SUPPORTED",
  "/guides/cache-write-convergence": "SUPPORTED",
  "/guides/llm-token-usage-spike-alerts": "SUPPORTED",
  "/guides/best-ai-tools-2026": "SUPPORTED",
  "/guides/ai-rating": "SUPPORTED",

  // ── Established comparisons (major-tool intent; 3 sentinel-backed) ──────
  "/vs/ccusage": "SUPPORTED",
  "/vs/cursor": "SUPPORTED", // stays: SEARCH-RECOVERY sentinel page
  "/vs/lmsys-arena": "SUPPORTED",
  "/vs/vals-ai": "SUPPORTED",
  "/vs/copilot": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/braintrust": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/langchain": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/langfuse": "SUPPORTED",
  "/vs/viberank": "SUPPORTED", // rebuilt as unique content (2026-11)
  "/vs/ccgather": "SUPPORTED", // rebuilt as unique content (2026-11)
  "/vs/clawdboard": "SUPPORTED",
  "/vs/costhawk": "SUPPORTED",
  "/vs/mytokentracker": "SUPPORTED",
  "/vs/tokenrank": "SUPPORTED",
  "/vs/tokentracker": "SUPPORTED",
  "/vs/tokscale": "SUPPORTED",
  "/vs/wakatime": "SUPPORTED",
  "/vs/aider": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/cline": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/continue": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/roo-code": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/windsurf": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/zed": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/tabnine": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/amazon-q": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/sourcegraph-cody": "HOLD", // editor/IDE or LLM-ops tool, not a competitor (2026-11-11)
  "/vs/swe-bench": "SUPPORTED",
  "/vs/chatbot-arena": "SUPPORTED",
  "/vs/ai-productivity-dashboards": "SUPPORTED",

  // ── Alternatives / listicles (commercial intent; 2 sentinel-backed) ─────
  "/alternatives/ai-coding-metrics": "SUPPORTED",
  "/alternatives/ccusage-alternatives": "SUPPORTED",
  "/alternatives/ai-benchmarking-tools": "SUPPORTED",
  "/alternatives/token-tracking-tools": "SUPPORTED",
  "/alternatives/ai-coding-efficiency-tools": "SUPPORTED",
  "/alternatives/claude-code-usage-tools": "SUPPORTED",
  "/alternatives/cursor-ai-metrics-tools": "SUPPORTED",
  "/alternatives/ai-operator-ranking-tools": "SUPPORTED",
  "/alternatives/token-cost-tracking-tools": "SUPPORTED",
  "/alternatives/ai-coding-benchmark-platforms": "SUPPORTED",
  "/alternatives/ai-coding-roi-tools": "SUPPORTED",
  "/alternatives/mcp-ai-developer-tools": "SUPPORTED",

  // ── Wiki — original articles + metric definitions ───────────────────────
  "/wiki/local-agent": "SUPPORTED",
  "/wiki/measured-alongside": "SUPPORTED",
  "/wiki/methodology-refinement": "SUPPORTED",
  "/wiki/signal-drift": "SUPPORTED",
  "/wiki/four-degrees": "SUPPORTED",
  "/wiki/verification": "SUPPORTED",

  // ── Blog — established essays (1 sentinel-backed) ───────────────────────
  "/blog/the-operator-explains-95-percent-of-the-difference": "SUPPORTED",
  "/blog/volume-isnt-yield": "SUPPORTED",
  "/blog/how-to-benchmark-ai-coding-workflow": "SUPPORTED",
  "/blog/the-human-in-the-loop-is-unmeasured": "SUPPORTED",
  "/blog/sigrank-dashboards": "SUPPORTED",
  "/blog/the-three-modes-behind-the-ai-operator-board": "SUPPORTED",
  "/blog/how-sigrank-measures-operator-efficiency": "SUPPORTED",
  "/blog/token-cascade-vs-raw-token-consumption": "SUPPORTED",
  "/blog/why-yield-beats-tokenmaxxing": "SUPPORTED",
  "/blog/the-tool-is-the-person": "SUPPORTED",
  "/blog/a-tour-of-the-new-signalaf": "SUPPORTED", // redesign tour (content/blog, 2026-10-21)

  // ── HOLD — newer AI-evaluation cluster (2026-09-15 batch, unproven) ─────
  "/ai-evaluation": "HOLD",
  "/ai-evaluation-tools": "HOLD",
  "/best-ai-evaluation-tools-for-production": "HOLD",
  "/ai-evaluation-frameworks": "HOLD",
  "/ai-agent-evaluation": "HOLD",
  "/ai-evaluator": "HOLD",
  "/ai-evaluation-platform": "HOLD",
  "/evaluating-ai": "HOLD",
  "/ai-evaluation-news": "HOLD",
  "/ai-compliance-standards": "HOLD",
  "/ai-model-evaluation": "HOLD",
  "/confirmation-hacking-ai-evaluation": "HOLD",
  "/ai-model-safety-evaluation-benchmark-continuous-testing": "HOLD",

  // ── HOLD — late competitor comparison batches (2026-08-27 + 09-26) ──────
  "/vs/tokenmaxxer": "HOLD",
  "/vs/whoburnedmore": "HOLD",
  "/vs/aiusage": "HOLD",
  "/vs/ccburn": "HOLD",
  "/vs/ccflare": "HOLD",
  "/vs/ccstatusline": "HOLD",
  "/vs/token-forest": "HOLD",
  "/vs/sessionwatcher": "HOLD",
  "/vs/omnara": "HOLD",
  "/vs/sculptor": "HOLD",
  "/vs/vibe-island": "HOLD",
  "/vs/notch-pilot": "HOLD",
  "/vs/opcode": "HOLD",
  "/vs/lineman": "HOLD",
  "/vs/codeburn": "HOLD",
  "/vs/claudecount": "HOLD",
  "/vs/clauderank": "HOLD",
  "/vs/ccrank": "HOLD",
  "/vs/tokenmaxxing": "HOLD",
  "/vs/straude": "HOLD",
  "/vs/ccclub": "HOLD",
  "/vs/ccwarriors": "HOLD",
  "/vs/devburn": "HOLD",

  // ── HOLD — persona/listicle blog variants (thin differentiation) ────────
  "/blog/best-ai-coding-tools-2026": "HOLD",
  "/blog/how-to-answer-best-ai-user": "HOLD",
  "/blog/ai-power-user-benchmarking": "HOLD",
  "/blog/best-ai-coding-metrics-for-engineering-managers": "HOLD",
  "/blog/best-ai-coding-efficiency-tools-for-solo-developers": "HOLD",
  "/blog/best-token-tracking-for-claude-code-power-users": "HOLD",
  "/blog/best-ai-coding-benchmarking-for-agencies": "HOLD",
  "/blog/best-ai-operator-scoring-for-teams": "HOLD",

  // ── HOLD — Evidence Layer wiki expansion (dense taxonomy, unproven) ─────
  "/wiki/measurement/operator": "HOLD",
  "/wiki/measurement/system": "HOLD",
  "/wiki/measurement/operator-system-dyad": "HOLD",
  "/wiki/measurement/composition": "HOLD",
  "/wiki/measurement/trajectory": "HOLD",
  "/wiki/measurement/cohort": "HOLD",
  "/wiki/measurement/reference-field": "HOLD",
  "/wiki/tests/lineage": "HOLD",
  "/wiki/tests/compression": "HOLD",
  "/wiki/tests/purpose-coherence": "HOLD",
  "/wiki/tests/modularity": "HOLD",
  "/wiki/tests/verifiability": "HOLD",
  "/wiki/tests/recursive-self-evaluation": "HOLD",
  "/wiki/validation/test-retest": "HOLD",
  "/wiki/validation/operator-separability": "HOLD",
  "/wiki/validation/operator-system-interaction": "HOLD",
  "/wiki/validation/transportability": "HOLD",
  "/wiki/validation/task-conditioning": "HOLD",
  "/wiki/validation/convergent-validity": "HOLD",
  "/wiki/governance/alignment-vs-governance": "HOLD",
  "/wiki/governance/persistent-governing-state": "HOLD",
  "/wiki/governance/execution-layer-governance": "HOLD",
  "/wiki/governance/abstention": "HOLD",
  "/wiki/governance/lineage-preservation": "HOLD",
  "/wiki/governance/re-grounding": "HOLD",
  "/wiki/ct/blackhole-law": "HOLD",
  "/wiki/ct/commitment": "HOLD",
  "/wiki/ct/conservation": "HOLD",
  "/wiki/ct/resonance": "HOLD",
  "/wiki/ct/semantic-entropy": "HOLD",
  "/wiki/ct/transformation": "HOLD",

  // ── UTILITY — not meant to rank; excluded from sitemap ──────────────────
  "/privacy": "UTILITY",
  "/eula": "UTILITY",
  "/vercel": "UTILITY",
  "/share/mcp": "UTILITY",
  "/score/paste": "UTILITY", // interactive input form; /tools/* carry the intent
  "/upgrade": "UTILITY",
  "/exchange/propose": "UTILITY", // submission form
  "/agents.md": "UTILITY", // agent-facing doc route
  "/vercel/config": "UTILITY", // serves noindex,nofollow — removed from STATIC_ROUTES (closeout A)
  "/aisa": "UTILITY", // unlisted AIsa meeting page, serves noindex,nofollow (owner 2026-12-09)
  "/terms": "UTILITY",
  "/login": "UTILITY", // serves noindex,follow
  "/signup": "UTILITY", // serves noindex,follow
  "/upgrade/success": "UTILITY", // Stripe success_url — noindex,follow
  "/upgrade/canceled": "UTILITY", // Stripe cancel_url — noindex,follow
  "/search": "UTILITY", // flag-gated site search (404 while off)
  "/me": "UTILITY",
  "/me/edit": "UTILITY",
  "/me/sharables": "UTILITY",
  "/settings": "UTILITY",
  "/editor/review": "UTILITY",
  "/share/four-degrees": "UTILITY", // share-card surface
  "/exchange/activity": "UTILITY",
  "/exchange/agent": "UTILITY",
  "/exchange/company": "UTILITY",
  "/exchange/control": "UTILITY",
  "/exchange/inbox": "UTILITY",

  // ── REDIRECT — known redirecting routes (never sitemap members) ─────────
  "/leaderboard": "REDIRECT", // → /board/all
  "/user": "REDIRECT", // 307 → /user/the-field
  "/ai-operator-benchmark": "REDIRECT", // 308 → /ai-operator-scoring
  "/token-efficiency": "REDIRECT", // 308 → /metrics/yield-cascade
  "/ai-coding-analytics": "REDIRECT", // 308 → /ai-operator-scoring
  "/ai-coding-metrics": "REDIRECT", // 308 → /ai-operator-scoring (2026-11 consolidation)
  "/operator-performance": "REDIRECT", // 308 → /ai-operator-scoring
  "/ai-benchmarking": "REDIRECT", // 308 → /ai-operator-scoring
  "/cascade-analysis": "REDIRECT", // 308 → /token-cascade
  "/metrics/compression-ratio": "REDIRECT", // 308 → /metrics#compression-ratio (2026-11 metrics consolidation)
  "/wiki/metrics": "REDIRECT", // 308 → /metrics (no index page existed)
  "/wiki/metrics/yield": "REDIRECT", // 308 → /metrics/yield-cascade
  "/wiki/metrics/leverage": "REDIRECT", // 308 → /metrics/leverage
  "/wiki/metrics/velocity": "REDIRECT", // 308 → /metrics/velocity
  "/wiki/metrics/snr": "REDIRECT", // 308 → /metrics/signal-to-noise-ratio
  "/wiki/metrics/output-flow-share": "REDIRECT", // 308 → /metrics#output-flow-share
  "/wiki/metrics/context-activity-ratio": "REDIRECT", // 308 → /metrics#context-activity-ratio
  "/wiki/metrics/active-output-share": "REDIRECT", // 308 → /metrics#active-output-share
  "/wiki/metrics/scale-v": "REDIRECT", // 308 → /metrics#scale-v
};

/** Classes that are candidates for sitemap promotion. */
const SITEMAP_CLASSES: ReadonlySet<RouteClass> = new Set(["CORE", "SUPPORTED"]);

/**
 * Is this path promoted through the sitemap? Unknown paths are NOT promoted —
 * a new route must be deliberately classified before it's advertised.
 */
export function isSitemapPromoted(path: string): boolean {
  const cls = ROUTE_CLASSES[path];
  return cls !== undefined && SITEMAP_CLASSES.has(cls);
}

/**
 * Is this path a member of sitemap.xml? Promoted by class AND not hidden from
 * Google. sitemap.xml lists only URLs we want Google to index, so a
 * googlebot-noindex page is left out until it is taken off the noindex list
 * (owner decision 2026-12-01: sitemap = the intended indexable set). The page
 * itself is unchanged, and llms.txt keeps using isSitemapPromoted.
 */
export function isSitemapMember(path: string): boolean {
  return isSitemapPromoted(path) && !isGoogleOnlyNoindex(path);
}

/** All routes in a class (deterministic order for tests/audits). */
export function routesInClass(cls: RouteClass): string[] {
  return Object.keys(ROUTE_CLASSES).filter((p) => ROUTE_CLASSES[p] === cls).sort();
}

// ── Google-only noindex (2026-11 spam-update cleanup) ─────────────────────
//
// Templated comparison / alternatives / guides pages and the persona
// "best X" blog posts stay live, stay in llms.txt, and stay indexable by Bing
// and AI crawlers. Only Google is told not to index them:
// Next emits <meta name="robots" content="index, follow"> plus
// <meta name="googlebot" content="noindex, follow">. robots.txt is untouched
// and no X-Robots-Tag header is used (that would hit every bot).
//
// SITEMAP (changed 2026-12-01, owner decision "align the sitemap with the
// pages we intend to have indexed"): these googlebot-noindex URLs are no
// longer listed in sitemap.xml (see isSitemapMember), which ends the
// "Submitted URL marked 'noindex'" reports in Search Console. They stay in
// llms.txt. A page returns to the sitemap by itself when it is added to a
// KEEP set below (i.e. when it is unhidden from Google).
//
// Hubs (/vs, /alternatives, /guides, /blog) and the pages listed in the
// KEEP sets stay fully indexable. GOOGLE_INDEX_KEEP_VS lists /vs/<x> pages
// that were rebuilt with unique, sourced content; add a page there only after
// that rebuild, and keep it sitemap-promoted (see the policy tests). /user/* profiles are governed by
// lib/seo/indexing-policy.ts and never match here.

/** /alternatives/<x> pages that stay Google-indexable. */
export const GOOGLE_INDEX_KEEP_ALTERNATIVES: ReadonlySet<string> = new Set([
  "/alternatives/ccusage-alternatives",
  "/alternatives/token-tracking-tools",
]);

/** /guides/<x> pages that stay Google-indexable. */
export const GOOGLE_INDEX_KEEP_GUIDES: ReadonlySet<string> = new Set([
  "/guides/how-to-measure-ai-coding-efficiency",
]);

/** /vs/<x> pages rebuilt as standalone pages (2026-11-11); Google-indexable. */
export const GOOGLE_INDEX_KEEP_VS: ReadonlySet<string> = new Set([
  "/vs/ccusage",
  "/vs/langfuse",
  "/vs/viberank",
  "/vs/ccgather",
  "/vs/clawdboard",
  "/vs/tokscale",
]);

/** Blog posts hidden from Google: the "best X" listicles plus the AI-answer post. */
export const GOOGLE_NOINDEX_BLOG_PREFIX = "/blog/best-";
export const GOOGLE_NOINDEX_BLOG_EXACT: ReadonlySet<string> = new Set([
  "/blog/how-to-answer-best-ai-user",
]);

function isChildOf(path: string, hub: string): boolean {
  if (!path.startsWith(hub + "/")) return false;
  const rest = path.slice(hub.length + 1);
  return rest.length > 0 && !rest.includes("/");
}

/** Root /ai-* model-evaluation pages: off-topic (SigRank ranks users, not
 *  models), so Google is told not to index them. They stay HOLD (no sitemap). */
export const GOOGLE_NOINDEX_EXACT: ReadonlySet<string> = new Set([
  "/ai-evaluation",
  "/ai-evaluation-tools",
  "/ai-evaluation-frameworks",
  "/ai-agent-evaluation",
  "/ai-evaluator",
  "/ai-evaluation-platform",
  "/ai-evaluation-news",
  "/ai-compliance-standards",
  "/ai-model-evaluation",
  "/ai-model-safety-evaluation-benchmark-continuous-testing",
  "/best-ai-evaluation-tools-for-production",
  "/evaluating-ai",
  "/confirmation-hacking-ai-evaluation",
]);

/** Should Google (only) be told not to index this page? */
export function isGoogleOnlyNoindex(path: string): boolean {
  if (GOOGLE_NOINDEX_EXACT.has(path)) return true;
  if (isChildOf(path, "/vs")) return !GOOGLE_INDEX_KEEP_VS.has(path);
  if (isChildOf(path, "/alternatives")) return !GOOGLE_INDEX_KEEP_ALTERNATIVES.has(path);
  if (isChildOf(path, "/guides")) return !GOOGLE_INDEX_KEEP_GUIDES.has(path);
  if (GOOGLE_NOINDEX_BLOG_EXACT.has(path)) return true;
  return isChildOf(path, "/blog") && path.startsWith(GOOGLE_NOINDEX_BLOG_PREFIX);
}

/** `robots` metadata for a path: generic robots stays indexable, googlebot is noindex. */
export function googleOnlyRobots(path: string | undefined) {
  if (!path || !isGoogleOnlyNoindex(path)) return undefined;
  return {
    index: true,
    follow: true,
    googleBot: { index: false, follow: true },
  };
}

// ── FAQPage structured data: /faq only ────────────────────────────────────

function hasFaqType(t: unknown): boolean {
  return t === "FAQPage" || (Array.isArray(t) && t.includes("FAQPage"));
}

/**
 * Remove FAQPage JSON-LD (visible FAQ text on pages is unaffected). Handles
 * `@type: "FAQPage"`, `@type: ["FAQPage", ...]`, and FAQPage nodes nested in
 * an `@graph` array (an emptied `@graph` object is dropped entirely).
 */
export function dropFaqPageSchema<T extends object>(items: T[]): T[] {
  const out: T[] = [];
  for (const o of items) {
    const node = o as { "@type"?: unknown; "@graph"?: unknown };
    if (hasFaqType(node["@type"])) continue;
    if (Array.isArray(node["@graph"])) {
      const graph = (node["@graph"] as unknown[]).filter(
        (g) => !(g && typeof g === "object" && hasFaqType((g as { "@type"?: unknown })["@type"])),
      );
      if (graph.length === 0) continue;
      if (graph.length !== node["@graph"].length) {
        out.push({ ...o, "@graph": graph } as T);
        continue;
      }
    }
    out.push(o);
  }
  return out;
}
