/**
 * Unit tests for the README badge renderer (lib/badge/svg.ts).
 *   node --experimental-strip-types --test __tests__/seo/badge-svg.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  BADGE_CACHE_CONTROL, badgeResponse, badgeText, escapeXml,
  parseBadgeMetric, compactYield, canonicalBadgeQuery, BADGE_SHORT_CACHE_CONTROL, isUnqueryableCodename, markdownEncodeCodename, BADGE_ERROR_CACHE_CONTROL, renderBadgeSvg, stripSvgSuffix,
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
  assert.ok(!src.includes("decodeCodename"));
  assert.ok(src.includes("getOperator(codename, true)"));
  assert.ok(src.includes('TOKEN_METRICS["Y.01"]'));
  assert.ok(!/getLeaderboard\(|import[^;]*getLeaderboard/.test(src));
});

test("badge route stays out of the sitemap and llms lists", async () => {
  for (const f of ["../../app/sitemap.ts", "../../lib/seo/llms-pages.ts", "../../lib/seo/search-index-policy.ts"]) {
    const src = await readFile(new URL(f, import.meta.url), "utf8");
    assert.ok(!/["`(\s]\/badge\//.test(src) && !src.includes('"/badge"'), f);
  }
});

test("security headers present, noindex kept", () => {
  const h = badgeResponse("<svg/>").headers;
  assert.equal(h.get("x-content-type-options"), "nosniff");
  assert.equal(h.get("content-security-policy"), "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  assert.equal(h.get("cross-origin-resource-policy"), "cross-origin");
  assert.equal(h.get("x-robots-tag"), "noindex");
});

test("error responses use the short cache", () => {
  const res = badgeResponse("<svg/>", BADGE_ERROR_CACHE_CONTROL);
  assert.equal(res.headers.get("cache-control"), "public, s-maxage=60, stale-if-error=3600");
});

test("input bounds: long, empty and control-character codenames skip the DB", () => {
  assert.equal(isUnqueryableCodename("a".repeat(65)), true);
  assert.equal(isUnqueryableCodename("a".repeat(64)), false);
  assert.equal(isUnqueryableCodename(""), true);
  assert.equal(isUnqueryableCodename("a\u0000b"), true);
  assert.equal(isUnqueryableCodename("a\nb"), true);
  assert.equal(isUnqueryableCodename("Trans·Vault"), false);
});

test("escapeXml strips XML-illegal characters", () => {
  assert.equal(escapeXml("a\u0000b\u0008c\u000Bd\u000Ce\u000Ef\u001Fg\uFFFEh\uFFFFi"), "abcdefghi");
  assert.equal(escapeXml("t\tn\nr\r"), "t\tn\nr\r");
});

test("markdown snippet encoding covers parentheses", () => {
  assert.equal(markdownEncodeCodename("a(b)c d"), "a%28b%29c%20d");
});

test("compactYield promotes units at rounding boundaries", () => {
  assert.equal(compactYield(999999), "1.00M");
  assert.equal(compactYield(999950), "1.00M");
  assert.equal(compactYield(999.6), "1.0K");
  assert.equal(compactYield(1234.5), "1.2K");
  assert.equal(compactYield(2.5e6), "2.50M");
  assert.equal(compactYield(999999999), "1.00B");
});

test("canonical query: only a single allowlisted metric passes without redirect", () => {
  const q = (s) => canonicalBadgeQuery(new URLSearchParams(s));
  assert.equal(q(""), null);
  assert.equal(q("metric=yield"), null);
  assert.equal(q("metric=class"), null);
  assert.equal(q("x=123"), "");
  assert.equal(q("metric=grade"), "");
  assert.equal(q("metric=yield&x=1"), "?metric=yield");
  assert.equal(q("metric=yield&metric=rank"), "?metric=yield");
});

test("short cache for neutral/pending, no long SWR", () => {
  assert.equal(BADGE_SHORT_CACHE_CONTROL, "public, s-maxage=300");
  assert.equal(badgeResponse("<svg/>", BADGE_SHORT_CACHE_CONTROL).headers.get("cache-control"), "public, s-maxage=300");
});

test("badge text carries textLength with spacingAndGlyphs", () => {
  const svg = renderBadgeSvg("SigRank", "#1");
  assert.equal((svg.match(/textLength="\d+" lengthAdjust="spacingAndGlyphs"/g) || []).length, 2);
});

test("route redirects non-canonical URLs before any DB call; snippet uses shared origin", async () => {
  const src = await readFile(new URL("../../app/badge/[codename]/route.ts", import.meta.url), "utf8");
  assert.ok(src.indexOf("status: 308") < src.indexOf("getOperator(codename, true)"));
  const snip = await readFile(new URL("../../components/profile/ReadmeBadgeSnippet.tsx", import.meta.url), "utf8");
  assert.equal(snip.split("signalaf.com").length, 1, "snippet must not hard-code the site origin");
});
