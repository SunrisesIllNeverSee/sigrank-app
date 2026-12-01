/**
 * LearnCompareLinks — visible "Learn / Compare" link block at the foot of the
 * homepage board stage (SEO crawl-focus, 2026-11-30).
 *
 * Server component: the links are in the server-rendered HTML, so crawlers
 * reach the index-eligible reference pages in one click from "/". Only pages
 * Google is allowed to index are listed — /vs/* and /alternatives/* come from
 * the keep-indexable sets in lib/seo/search-index-policy.ts, so a page that is
 * googlebot-noindex can never be linked here by mistake. Styled by .ws-learn
 * in components/live/proto-scoped.css.
 */
import Link from "next/link";
import {
  GOOGLE_INDEX_KEEP_ALTERNATIVES,
  GOOGLE_INDEX_KEEP_VS,
} from "@/lib/seo/search-index-policy";

const LEARN: ReadonlyArray<{ href: string; label: string }> = [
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

export function LearnCompareLinks() {
  const compare = [...GOOGLE_INDEX_KEEP_VS].map((href) => ({
    href,
    label: labelFor(href, "vs"),
  }));
  const alternatives = [...GOOGLE_INDEX_KEEP_ALTERNATIVES].map((href) => ({
    href,
    label: labelFor(href, "alternatives"),
  }));
  const groups = [
    { heading: "Learn", links: LEARN },
    { heading: "Compare", links: compare },
    { heading: "Alternatives", links: alternatives },
  ];
  return (
    <nav aria-label="Learn and compare" className="ws-learn">
      {groups.map((g) => (
        <div key={g.heading} className="ws-learn-col">
          <h2 className="ws-learn-h">{g.heading}</h2>
          <ul>
            {g.links.map((l) => (
              <li key={l.href}>
                <Link href={l.href}>{l.label}</Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}
