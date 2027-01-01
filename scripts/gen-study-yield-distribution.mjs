#!/usr/bin/env node
/**
 * scripts/gen-study-yield-distribution.mjs — Yield distribution of the July 2026
 * study, for the two charts on /field and the statistics registry.
 *
 * Usage: node scripts/gen-study-yield-distribution.mjs <dir with the original scrape> [out file]
 * The directory holds tokscale-leaderboard.json and tokscale-bot-analysis.json.
 * They name operators, so they are not in this repository. Output is aggregate only.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const [dir, out = "public/data/study-yield-distribution.json"] = process.argv.slice(2);
if (!dir) {
  console.error("usage: gen-study-yield-distribution.mjs <source dir> [out file]");
  process.exit(1);
}
const read = (name) => JSON.parse(readFileSync(resolve(dir, name), "utf8"));
const scrape = read("tokscale-leaderboard.json");
const flagged = new Set(
  read("tokscale-bot-analysis.json")
    .users.filter((u) => u.classification === "bot" || u.classification === "suspect")
    .map((u) => u.handle),
);

const yieldOf = (u) => {
  const { inputTokens: i = 0, outputTokens: o = 0, cacheReadTokens: r = 0 } = u.stats;
  return i > 0 ? (r * o) / (i * i) : null;
};
/** Linear interpolation between ranks (the numpy and Excel default). */
const at = (sorted, p) => {
  const k = (sorted.length - 1) * p;
  const lo = Math.floor(k);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (k - lo);
};
const round = (v) => Math.round(v * 100) / 100;
const ascending = (list) => list.sort((a, b) => a - b);

const rows = scrape.users;
const unflagged = rows.filter((u) => !flagged.has(u.handle));
const all = ascending(rows.map((u) => yieldOf(u) ?? 0));
const chart = ascending(unflagged.map(yieldOf).filter((y) => y > 0));

// 40 equal bins on a log10 axis that covers every value.
const BINS = 40;
const min = Math.floor(Math.log10(chart[0]));
const max = Math.ceil(Math.log10(chart[chart.length - 1]));
const counts = new Array(BINS).fill(0);
for (const y of chart) {
  counts[Math.min(BINS - 1, Math.floor(((Math.log10(y) - min) / (max - min)) * BINS))]++;
}

const P = { p10: 0.1, p50: 0.5, p75: 0.75, p90: 0.9, p95: 0.95, p99: 0.99, p999: 0.999 };
const result = {
  scraped_at: scrape.scraped_at,
  source: "https://tokscale.ai/leaderboard",
  rows: rows.length,
  distinct_operators: new Set(rows.map((u) => u.handle)).size,
  all_rows: { observations: all.length, median: round(at(all, 0.5)), max: round(all[all.length - 1]) },
  chart_cohort: {
    description: "rows not flagged by the source screen, with a Yield above zero",
    unflagged_rows: unflagged.length,
    observations: chart.length,
    percentiles: Object.fromEntries(Object.entries(P).map(([k, p]) => [k, round(at(chart, p))])),
    histogram: { scale: "log10", min, max, counts },
  },
};
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
