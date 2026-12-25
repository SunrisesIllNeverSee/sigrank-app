/**
 * /otel is public by link but stays out of search results (owner, 2026-12-25).
 * Run: node --experimental-strip-types --test __tests__/seo/otel-noindex.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("/otel and its sub-pages send noindex", () => {
  assert.match(
    read("next.config.ts"),
    /source: "\/otel\/:path\*",\s*headers: \[\{ key: "X-Robots-Tag", value: "noindex" \}\]/,
  );
});

test("robots.txt does not block /otel, or crawlers would never see the noindex", () => {
  assert.doesNotMatch(read("app/robots.ts"), /["'`]\/otel/);
});
