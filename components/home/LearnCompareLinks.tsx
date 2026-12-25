/**
 * LearnCompareLinks — visible link block to the core pages (SEO crawl-focus,
 * 2026-11-30; extended 2026-12-01 for the signalaf.com recovery).
 *
 * Rendered at the foot of every board window (homepage included) and on the
 * hub pages /field, /metrics, /blog and /science. Server component: the links
 * are in the server-rendered HTML, so crawlers reach the board windows and the
 * core product, methodology, research and tool pages in one click. Before
 * 2026-12-01 the board windows were reachable only through a <select> (no
 * href) and several core pages had footer links only.
 *
 * Only pages Google is allowed to index are listed — /vs/* and /alternatives/*
 * come from the keep-indexable sets in lib/seo/search-index-policy.ts, so a
 * page that is googlebot-noindex can never be linked here by mistake
 * (__tests__/ui/home-crawl-focus.test.tsx also checks every href is a sitemap
 * member). Styled by .ws-learn in components/live/proto-scoped.css.
 *
 * `current` is the path of the page rendering the block; its own link gets
 * aria-current="page".
 */
import Link from "next/link";
import {
  GOOGLE_INDEX_KEEP_ALTERNATIVES,
  GOOGLE_INDEX_KEEP_VS,
} from "@/lib/seo/search-index-policy";

type LinkItem = { href: string; label: string };

/** The four board windows (same slugs as lib/board/windows BOARD_WINDOWS). */
const BOARDS: ReadonlyArray<LinkItem> = [
  { href: "/board/all", label: "All-time leaderboard" },
  { href: "/board/7d", label: "7-day leaderboard" },
  { href: "/board/30d", label: "30-day leaderboard" },
  { href: "/board/90d", label: "90-day leaderboard" },
];

const PRODUCT: ReadonlyArray<LinkItem> = [
  { href: "/sigrank", label: "What SigRank is" },
  { href: "/plugin", label: "SigRank in ChatGPT, Codex and Claude" },
  { href: "/claude-code-usage", label: "Claude Code usage" },
  { href: "/codex-usage", label: "Codex usage" },
  { href: "/gemini-cli-usage", label: "Gemini CLI usage" },
  { href: "/tools/yield-calculator", label: "Yield calculator" },
];

const LEARN: ReadonlyArray<LinkItem> = [
  { href: "/methodology", label: "Methodology" },
  { href: "/science", label: "The science behind the board" },
  { href: "/token-telemetry", label: "Token telemetry explained" },
  { href: "/ai-operator-scoring", label: "AI operator scoring" },
  { href: "/metrics", label: "Metric definitions" },
  {
    href: "/guides/how-to-measure-ai-coding-efficiency",
    label: "How to measure AI coding efficiency",
  },
];

const NAMES: Record<string, string> = {
  ccusage: "ccusage",
  langfuse: "Langfuse",
  viberank: "viberank",
  ccgather: "ccgather",
  clawdboard: "clawdboard",
  tokscale: "Tokscale",
  "ccusage-alternatives": "ccusage alternatives",
  "token-tracking-tools": "Token tracking tools",
};

function labelFor(path: string, prefix: "vs" | "alternatives"): string {
  const slug = path.split("/")[2] ?? path;
  const name =
    NAMES[slug] ??
    slug.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
  return prefix === "vs" ? `SigRank vs ${name}` : name;
}

export function LearnCompareLinks({ current, collapsed = false }: { current?: string; collapsed?: boolean } = {}) {
  const compare = [...GOOGLE_INDEX_KEEP_VS].map((href) => ({
    href,
    label: labelFor(href, "vs"),
  }));
  const alternatives = [...GOOGLE_INDEX_KEEP_ALTERNATIVES].map((href) => ({
    href,
    label: labelFor(href, "alternatives"),
  }));
  const groups: ReadonlyArray<{ heading: string; links: ReadonlyArray<LinkItem> }> = [
    { heading: "Leaderboards", links: BOARDS },
    { heading: "Product", links: PRODUCT },
    { heading: "Learn", links: LEARN },
    { heading: "Compare", links: compare },
    { heading: "Alternatives", links: alternatives },
  ];
  const links = (
    <nav aria-label="Leaderboards, product, learn and compare" className="ws-learn">
      {groups.map((g) => (
        <div key={g.heading} className="ws-learn-col">
          <h2 className="ws-learn-h">{g.heading}</h2>
          <ul>
            {g.links.map((l) => (
              <li key={l.href}>
                <Link href={l.href} aria-current={l.href === current ? "page" : undefined}>
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
  return collapsed ? (
    <details className="ws-learn-disclosure">
      <summary>Explore SigRank</summary>
      {links}
    </details>
  ) : links;
}
