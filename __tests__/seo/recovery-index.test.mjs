/**
 * __tests__/seo/recovery-index.test.mjs
 *
 * signalaf.com SEO recovery (owner decisions 2026-12-01):
 *   1. sitemap.xml lists only the pages we want Google to index: no profile
 *      URL, no googlebot-noindex URL, every entry backed by a real route.
 *   2. lastmod is sent only where the page has a real source date.
 *
 * Run: node --experimental-strip-types --test __tests__/seo/recovery-index.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { BOARD_WINDOWS } from "../../lib/board/windows.ts";
import {
  STATIC_ROUTES,
  staticSitemapEntries,
  operatorSitemapEntries,
} from "../../lib/seo/sitemap-entries.ts";
import {
  ROUTE_CLASSES,
  isGoogleOnlyNoindex,
  isSitemapMember,
  isSitemapPromoted,
} from "../../lib/seo/search-index-policy.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ORIGIN = "https://signalaf.test";

const entries = staticSitemapEntries(
  STATIC_ROUTES,
  BOARD_WINDOWS.map((w) => w.slug),
  ORIGIN,
);
const paths = entries.map((e) => new URL(e.url).pathname);

test("no sitemap URL is googlebot-noindex", () => {
  assert.deepEqual(paths.filter(isGoogleOnlyNoindex), []);
});

test("no sitemap URL is a profile or share page", () => {
  assert.deepEqual(paths.filter((p) => /^\/(user|s)(\/|$)/.test(p)), []);
  // Even an operator who meets every per-operator condition is not emitted.
  const rows = [
    { codename: "claimedop", claimed: true, status: "active", profile_visibility: "public", has_metric_snapshot: true },
  ];
  assert.deepEqual(operatorSitemapEntries(rows, ORIGIN), []);
});

test("app/sitemap.ts skips the operator query while profiles are out of the index", () => {
  const src = readFileSync(join(ROOT, "app/sitemap.ts"), "utf8");
  assert.match(src, /if \(OPERATOR_PROFILES_SEARCH_INDEXABLE\) \{\s*try \{\s*operatorEntries = operatorSitemapEntries\(/);
});

test("the googlebot-noindex pages taken out of the sitemap are still routed and still promoted for llms.txt", () => {
  const removed = STATIC_ROUTES.map((r) => r.path).filter(
    (p) => isSitemapPromoted(p) && isGoogleOnlyNoindex(p),
  );
  // 31 on 2026-12-01 (11 /vs, 10 /alternatives, 10 /guides). The number drops
  // as pages are rebuilt and unhidden, so only the shape is pinned: each one
  // is a child of the three protected hubs.
  assert.ok(removed.length <= 31, `more pages hidden than on 2026-12-01: ${removed.length}`);
  for (const p of removed) {
    assert.match(p, /^\/(vs|alternatives|guides)\/[a-z0-9-]+$/, p);
    assert.equal(isSitemapMember(p), false, p);
    assert.ok(existsSync(join(ROOT, "app", p, "page.tsx")), `${p} page must stay live`);
  }
});

test("the hubs and the Google-indexable comparison pages stay in the sitemap", () => {
  for (const p of [
    "/vs", "/alternatives", "/guides", "/blog", "/metrics",
    "/vs/ccusage", "/vs/langfuse", "/vs/viberank", "/vs/ccgather", "/vs/clawdboard", "/vs/tokscale",
    "/alternatives/ccusage-alternatives", "/alternatives/token-tracking-tools",
    "/guides/how-to-measure-ai-coding-efficiency",
  ]) {
    assert.ok(paths.includes(p), `${p} must be in the sitemap`);
  }
});

test("the core product, research, methodology, metrics and tools pages are in the sitemap", () => {
  for (const p of [
    "/", "/board/all", "/board/7d", "/board/30d", "/board/90d", "/sigrank", "/score",
    "/claude-code-usage", "/codex-usage", "/gemini-cli-usage", "/methodology", "/science", "/research",
    "/metrics", "/metrics/yield-cascade", "/tools/yield-calculator", "/token-telemetry",
    "/ai-operator-scoring", "/wiki", "/hall", "/field", "/fieldhub", "/compare",
  ]) {
    assert.ok(paths.includes(p), `${p} must be in the sitemap`);
  }
});

function routeExists(path) {
  if (path === "/") return existsSync(join(ROOT, "app/page.tsx"));
  const dir = join(ROOT, "app", path);
  if (existsSync(join(dir, "page.tsx")) || existsSync(join(dir, "page.mdx"))) return true;
  const board = path.match(/^\/board\/([a-z0-9]+)$/);
  if (board) {
    return (
      existsSync(join(ROOT, "app/board/[window]/page.tsx")) &&
      BOARD_WINDOWS.some((w) => w.slug === board[1])
    );
  }
  // Static pages served by a next.config.ts rewrite to a file under public/.
  if (path === "/referee") return existsSync(join(ROOT, "public/referee-app/index.html"));
  const blog = path.match(/^\/blog\/([a-z0-9-]+)$/);
  if (blog) {
    return (
      existsSync(join(ROOT, "app/blog/[slug]/page.tsx")) &&
      existsSync(join(ROOT, "content/blog", `${blog[1]}.md`))
    );
  }
  return false;
}

test("every sitemap entry maps to an existing route", () => {
  assert.ok(paths.length > 60, `sitemap unexpectedly small: ${paths.length}`);
  assert.deepEqual(paths.filter((p) => !routeExists(p)), []);
});

test("no sitemap entry is a redirect or utility route", () => {
  for (const p of paths) {
    assert.ok(["CORE", "SUPPORTED"].includes(ROUTE_CLASSES[p]), `${p} is ${ROUTE_CLASSES[p]}`);
  }
});

// ── lastmod: real source dates only ─────────────────────────────────────────

function frontmatterDate(slug) {
  const raw = readFileSync(join(ROOT, "content/blog", `${slug}.md`), "utf8");
  const fm = raw.split(/^---\s*$/m)[1] ?? "";
  const pick = (key) => fm.match(new RegExp(`^${key}:\\s*["']?([^"'\\n]+)["']?\\s*$`, "m"))?.[1];
  // Same rule as app/blog/[slug]/page.tsx: dateModified = modified || timestamp.
  return pick("modified") ?? pick("timestamp");
}

test("content/blog posts carry their frontmatter date as lastmod", () => {
  const slugs = readdirSync(join(ROOT, "content/blog"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3));
  assert.ok(slugs.length >= 6);
  for (const slug of slugs) {
    const entry = entries.find((e) => e.url === `${ORIGIN}/blog/${slug}`);
    if (!entry) continue; // an article that is not sitemap-promoted
    const src = frontmatterDate(slug);
    assert.ok(src, `${slug} has no frontmatter date`);
    assert.ok(entry.lastModified instanceof Date, `${slug} sitemap entry has no lastModified`);
    assert.equal(entry.lastModified.toISOString(), new Date(src).toISOString(), slug);
  }
});

test("lastmod is declared only on pages with a known source date, never in the future", () => {
  // Hand-dated usage and reference pages: each carries a date set by hand when its facts were checked.
  const HAND_DATED = new Set(["/claude-code-usage", "/codex-usage", "/gemini-cli-usage", "/ai-operator-scoring"]);
  for (const r of STATIC_ROUTES.filter((r) => r.lastModified)) {
    const blog = r.path.match(/^\/blog\/([a-z0-9-]+)$/);
    const sourced = blog && existsSync(join(ROOT, "content/blog", `${blog[1]}.md`));
    assert.ok(sourced || HAND_DATED.has(r.path), `${r.path} declares lastModified without a source date`);
    assert.ok(r.lastModified.getTime() <= Date.now(), `${r.path} lastModified is in the future`);
  }
  // Board windows change hourly and have no single source date: no lastmod.
  for (const e of entries.filter((e) => new URL(e.url).pathname.startsWith("/board/"))) {
    assert.equal(e.lastModified, undefined, e.url);
  }
});

test("/gemini-cli-usage is in llms.txt, the CORE policy set and the guides listing", () => {
  const llms = readFileSync(join(ROOT, "app/llms.txt/route.ts"), "utf8");
  assert.ok(llms.includes("/gemini-cli-usage"), "llms.txt must list /gemini-cli-usage");
  assert.equal(ROUTE_CLASSES["/gemini-cli-usage"], "CORE");
  const guides = readFileSync(join(ROOT, "app/guides/page.tsx"), "utf8");
  assert.ok(guides.includes('href: "/gemini-cli-usage"'), "guides listing must link /gemini-cli-usage");
});
