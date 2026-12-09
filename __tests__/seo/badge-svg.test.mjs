/**
 * Unit tests for the README badge renderer (lib/badge/svg.ts).
 *   node --experimental-strip-types --test __tests__/seo/badge-svg.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  BADGE_CACHE_CONTROL, badgeResponse, badgeText, escapeXml,
  parseBadgeMetric, renderBadgeSvg, stripSvgSuffix,
} from "../../lib/badge/svg.ts";

const YN = "Υ Yield";
const op = { classTier: "IGNITER I", rank: 7, yieldValue: 1234.5, pending: false };

test("escapes <script>&\"' in every interpolated string", () => {
  const nasty = `<script>&"'`;
  const svg = renderBadgeSvg(nasty, nasty);
  assert.ok(!svg.includes("<script>"));
  assert.ok(svg.includes("&lt;script&gt;&amp;&quot;&apos;"));
  assert.equal(escapeXml(nasty), "&lt;script&gt;&amp;&quot;&apos;");
});

test("metric allowlist is exactly rank / yield / class", () => {
  for (const m of ["rank", "yield", "class"]) assert.equal(parseBadgeMetric(m), m);
  for (const m of ["grade", "percentile", "", null, undefined, "RANK", "yield "])
    assert.equal(parseBadgeMetric(m), "rank");
});

test("labels come from canon; no grade or percentile", () => {
  assert.equal(badgeText(op, "yield", YN).label, "Υ Yield");
  assert.equal(badgeText(op, "yield", YN).value, "1.2K");
  assert.equal(badgeText(op, "class", YN).value, "IGNITER I");
  const rank = badgeText(op, "rank", YN).value;
  assert.ok(rank.startsWith("#7") && rank.includes("Υ Yield"));
  assert.ok(!/grade|top \d|percentile|%/i.test(rank));
});

test("unknown operator gets the neutral SigRank | not ranked badge", () => {
  assert.deepEqual(badgeText(null, "yield", YN), { label: "SigRank", value: "not ranked" });
});

test("response is 200 with the required headers", () => {
  const res = badgeResponse(renderBadgeSvg("SigRank", "not ranked"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/svg+xml; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "public, s-maxage=3600, stale-while-revalidate=86400");
  assert.equal(BADGE_CACHE_CONTROL, res.headers.get("cache-control"));
});

test("strips the .svg suffix", () => {
  assert.equal(stripSvgSuffix("Foo.svg"), "Foo");
  assert.equal(stripSvgSuffix("Foo.SVG"), "Foo");
  assert.equal(stripSvgSuffix("Foo"), "Foo");
});

test("route source: nodejs runtime, getOperator only, decodeCodename, no getLeaderboard", async () => {
  const src = await readFile(new URL("../../app/badge/[codename]/route.ts", import.meta.url), "utf8");
  assert.ok(src.includes('export const runtime = "nodejs"'));
  assert.ok(src.includes("getOperator"));
  assert.ok(src.includes("decodeCodename"));
  assert.ok(src.includes('TOKEN_METRICS["Y.01"]'));
  assert.ok(!/getLeaderboard\(|import[^;]*getLeaderboard/.test(src));
});

test("badge route stays out of the sitemap and llms lists", async () => {
  for (const f of ["../../app/sitemap.ts", "../../lib/seo/llms-pages.ts", "../../lib/seo/search-index-policy.ts"]) {
    const src = await readFile(new URL(f, import.meta.url), "utf8");
    assert.ok(!/["`(\s]\/badge\//.test(src) && !src.includes('"/badge"'), f);
  }
});
