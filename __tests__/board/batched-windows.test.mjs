/**
 * __tests__/board/batched-windows.test.mjs
 *
 * Unit tests for the submission-based batch tracking model.
 * Tests the pure computation (computeBatchedWindowsFromRows) — no Supabase.
 *
 * Model:
 *   B0 = first submission's all-time pillars (baseline)
 *   D_n = max(0, S_n - HW_{n-1}) per pillar (HW = running max; never negative)
 *   90d = sum of batches <=90 days old
 *   all = B0 + D1 + D2 + ... (never decreases)
 *
 *   node --test __tests__/board/batched-windows.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { computeBatchedWindowsFromRows } from "../../lib/board/batched-windows-core.ts";

// ---- Helpers ----

const addPillars = (a, b) => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheCreate: a.cacheCreate + b.cacheCreate,
  cacheRead: a.cacheRead + b.cacheRead,
});

const DAY = 86400000;
const T0 = new Date("2026-01-01T00:00:00Z").getTime();

function mkRow(date, pillars, platform = "claude") {
  return {
    submitted_at: date,
    window_type: "all_time",
    input_tokens: pillars.input,
    output_tokens: pillars.output,
    cache_creation_tokens: pillars.cacheCreate,
    cache_read_tokens: pillars.cacheRead,
    payload_json: { platform: { primary: platform } },
  };
}

const P50M = { input: 40_000_000, output: 5_000_000, cacheCreate: 8_000_000, cacheRead: 2_000_000 };
const P55M = { input: 44_000_000, output: 6_000_000, cacheCreate: 10_000_000, cacheRead: 3_000_000 };
const P60M = { input: 48_000_000, output: 7_000_000, cacheCreate: 12_000_000, cacheRead: 4_000_000 };
const P65M = { input: 52_000_000, output: 8_000_000, cacheCreate: 14_000_000, cacheRead: 5_000_000 };
const P75M = { input: 60_000_000, output: 10_000_000, cacheCreate: 20_000_000, cacheRead: 8_000_000 };

// ── Tests ───────────────────────────────────────────────────────────────────

test("empty rows → null", () => {
  assert.equal(computeBatchedWindowsFromRows([]), null);
});

test("single submission → baseline = all-time, 90d = all if age <=90", () => {
  const rows = [mkRow("2026-01-01T00:00:00Z", P50M)];
  const result = computeBatchedWindowsFromRows(rows, T0 + 30 * DAY);
  assert.ok(result);
  assert.deepEqual(result.perPlatform.claude.all, P50M);
  assert.deepEqual(result.perPlatform.claude["90d"], P50M);
  assert.equal(result.perPlatform.claude.submissionCount, 1);
  assert.equal(result.perPlatform.claude.baselineDate, "2026-01-01T00:00:00Z");
});

test("two submissions → delta = difference, all = baseline + delta", () => {
  const rows = [
    mkRow("2026-01-01T00:00:00Z", P50M),
    mkRow("2026-01-31T00:00:00Z", P60M),
  ];
  const result = computeBatchedWindowsFromRows(rows, T0 + 60 * DAY);
  assert.ok(result);

  const claude = result.perPlatform.claude;
  assert.equal(claude.submissionCount, 2);
  assert.equal(claude.batches[0].type, "baseline");
  assert.equal(claude.batches[1].type, "delta");

  // Delta = P60M - P50M per pillar
  const expectedDelta = {
    input: 8_000_000,
    output: 2_000_000,
    cacheCreate: 4_000_000,
    cacheRead: 2_000_000,
  };
  assert.deepEqual(claude.batches[1].pillars, expectedDelta);

  // all = baseline + delta = P60M
  assert.deepEqual(claude.all, P60M);

  // 90d = both batches (30d and 60d old, both <=90)
  assert.deepEqual(claude["90d"], P60M);
});

test("file deletion → delta = 0, all-time preserved", () => {
  // Day 0: 50M. Day 30: 60M. Day 60: 55M (files deleted — total went DOWN).
  const rows = [
    mkRow("2026-01-01T00:00:00Z", P50M),
    mkRow("2026-01-31T00:00:00Z", P60M),
    mkRow("2026-03-01T00:00:00Z", P55M),
  ];
  const result = computeBatchedWindowsFromRows(rows, T0 + 95 * DAY);
  assert.ok(result);

  const claude = result.perPlatform.claude;
  // Delta 2 = max(0, P55M - P60M) = 0 for all pillars that decreased
  assert.deepEqual(claude.batches[2].pillars, {
    input: 0,
    output: 0,
    cacheCreate: 0,
    cacheRead: 0,
  });

  // all = P50M + (P60M-P50M) + 0 = P60M (preserved — didn't shrink to P55M)
  assert.deepEqual(claude.all, P60M);
});

test("baseline expires from 90d after 90 days", () => {
  const rows = [
    mkRow("2026-01-01T00:00:00Z", P50M),  // baseline, day 0
    mkRow("2026-01-31T00:00:00Z", P60M),  // delta 1, day 30
    mkRow("2026-03-01T00:00:00Z", P75M),  // delta 2, day 60
  ];
  // Query at day 95 — baseline is 95 days old → expired from 90d
  const result = computeBatchedWindowsFromRows(rows, T0 + 95 * DAY);
  assert.ok(result);

  const claude = result.perPlatform.claude;
  // all = P50M + D1 + D2 = P75M
  assert.deepEqual(claude.all, P75M);

  // 90d = D1 (65 days old ✓) + D2 (35 days old ✓) — baseline expired
  const d1 = { input: 8_000_000, output: 2_000_000, cacheCreate: 4_000_000, cacheRead: 2_000_000 };
  const d2 = { input: 12_000_000, output: 3_000_000, cacheCreate: 8_000_000, cacheRead: 4_000_000 };
  assert.deepEqual(claude["90d"], addPillars(d1, d2));
});

test("multiple platforms → per-platform + combined", () => {
  const rows = [
    mkRow("2026-01-01T00:00:00Z", P50M, "claude"),
    mkRow("2026-01-01T00:00:00Z", { input: 10_000_000, output: 1_000_000, cacheCreate: 2_000_000, cacheRead: 500_000 }, "codex"),
  ];
  const result = computeBatchedWindowsFromRows(rows, T0 + 30 * DAY);
  assert.ok(result);

  assert.ok(result.perPlatform.claude);
  assert.ok(result.perPlatform.codex);

  // Combined = sum of both platforms
  assert.deepEqual(result.combined.all, {
    input: 50_000_000,
    output: 6_000_000,
    cacheCreate: 10_000_000,
    cacheRead: 2_500_000,
  });
});

test("combined 90d = sum of all platforms' 90d", () => {
  const rows = [
    mkRow("2026-01-01T00:00:00Z", P50M, "claude"),
    mkRow("2026-01-31T00:00:00Z", P60M, "claude"),
    mkRow("2026-01-15T00:00:00Z", { input: 5_000_000, output: 500_000, cacheCreate: 1_000_000, cacheRead: 100_000 }, "codex"),
  ];
  // Query at day 60
  const result = computeBatchedWindowsFromRows(rows, T0 + 60 * DAY);
  assert.ok(result);

  const claude90d = result.perPlatform.claude["90d"];
  const codex90d = result.perPlatform.codex["90d"];
  assert.deepEqual(result.combined["90d"], addPillars(claude90d, codex90d));
});

test("all-time never decreases across many submissions with deletions", () => {
  // Simulate: submit every 30 days for a year, with file deletions
  const rows = [
    mkRow("2026-01-01T00:00:00Z", P50M),  // baseline
    mkRow("2026-01-31T00:00:00Z", P60M),  // +10M delta
    mkRow("2026-03-01T00:00:00Z", P55M),  // files deleted → delta=0
    mkRow("2026-03-31T00:00:00Z", P65M),  // +10M new delta
    mkRow("2026-05-01T00:00:00Z", P60M),  // files deleted → delta=0
    mkRow("2026-05-31T00:00:00Z", P75M),  // +15M new delta
  ];
  const result = computeBatchedWindowsFromRows(rows, T0 + 365 * DAY);
  assert.ok(result);

  const claude = result.perPlatform.claude;
  // High-water rule: delta = max(0, S_n - running max of earlier submissions).
  // Readings 50, 60, 55, 65, 60, 75 (M): only growth past the old high counts,
  // so all = the highest reading ever seen = P75M. The old previous-reading
  // rule re-added the 55->65 and 60->75 climbs (68M input) = double counting.
  assert.deepEqual(claude.all, {
    input: 60_000_000,
    output: 10_000_000,
    cacheCreate: 20_000_000,
    cacheRead: 8_000_000,
  });
  assert.equal(claude.submissionCount, 6);
});

test("unknown platform defaults to 'other'", () => {
  const rows = [{
    submitted_at: "2026-01-01T00:00:00Z",
    window_type: "all_time",
    input_tokens: 1000,
    output_tokens: 100,
    cache_creation_tokens: 200,
    cache_read_tokens: 50,
    payload_json: null,  // no platform info
  }];
  const result = computeBatchedWindowsFromRows(rows, T0 + 30 * DAY);
  assert.ok(result);
  assert.ok(result.perPlatform.other);
});

test("batch ageDays computed correctly", () => {
  const rows = [mkRow("2026-01-01T00:00:00Z", P50M)];
  const result = computeBatchedWindowsFromRows(rows, T0 + 45 * DAY);
  assert.ok(result);
  assert.equal(result.perPlatform.claude.batches[0].ageDays, 45);
});

test("multi platform excluded from combined total (no double-counting)", () => {
  // Simulate: claude + codex individual submissions, plus a "multi" submission
  // that is the sum of both. The combined total must NOT include multi.
  const claudeP = { input: 40_000_000, output: 5_000_000, cacheCreate: 8_000_000, cacheRead: 2_000_000 };
  const codexP = { input: 10_000_000, output: 1_000_000, cacheCreate: 2_000_000, cacheRead: 500_000 };
  const multiP = {
    input: claudeP.input + codexP.input,
    output: claudeP.output + codexP.output,
    cacheCreate: claudeP.cacheCreate + codexP.cacheCreate,
    cacheRead: claudeP.cacheRead + codexP.cacheRead,
  };
  const rows = [
    mkRow("2026-01-01T00:00:00Z", claudeP, "claude"),
    mkRow("2026-01-01T00:00:00Z", codexP, "codex"),
    mkRow("2026-01-01T00:00:00Z", multiP, "multi"),
  ];
  const result = computeBatchedWindowsFromRows(rows, T0 + 30 * DAY);
  assert.ok(result);

  // per_platform should still include multi
  assert.ok(result.perPlatform.multi);
  assert.deepEqual(result.perPlatform.multi.all, multiP);

  // combined must equal claude + codex only (NOT + multi)
  assert.deepEqual(result.combined.all, {
    input: 50_000_000,
    output: 6_000_000,
    cacheCreate: 10_000_000,
    cacheRead: 2_500_000,
  });

  // combined must NOT be 2x (which would happen if multi was included)
  const combinedTotal = result.combined.all.input + result.combined.all.output +
    result.combined.all.cacheCreate + result.combined.all.cacheRead;
  const multiTotal = multiP.input + multiP.output + multiP.cacheCreate + multiP.cacheRead;
  assert.notEqual(combinedTotal, multiTotal * 2, "combined should not be double-counted");
});

// ── High-water rule + counting_version ──────────────────────────────────────

const total = (p) => p.input + p.output + p.cacheCreate + p.cacheRead;
const mk = (n) => ({ input: n, output: 0, cacheCreate: 0, cacheRead: 0 });
function mkV(date, pillars, platform, version) {
  const r = mkRow(date, pillars, platform);
  r.payload_json.platform.counting_version = version;
  return r;
}

test("dip to zero then recover does not double count (devin case)", () => {
  const rows = [
    mkRow("2026-10-13T00:00:00Z", mk(50_200), "devin"),
    mkRow("2026-10-15T00:00:00Z", mk(0), "devin"), // read timed out
    mkRow("2026-10-21T00:00:00Z", mk(51_300), "devin"),
  ];
  const r = computeBatchedWindowsFromRows(rows, T0 + 365 * DAY);
  assert.equal(r.perPlatform.devin.all.input, 51_300);
});

test("partial dip then recovery counts only growth above the high", () => {
  const rows = [
    mkRow("2026-01-01T00:00:00Z", mk(100)),
    mkRow("2026-01-02T00:00:00Z", mk(40)),
    mkRow("2026-01-03T00:00:00Z", mk(90)),
    mkRow("2026-01-04T00:00:00Z", mk(130)),
  ];
  const r = computeBatchedWindowsFromRows(rows, T0 + 10 * DAY);
  assert.equal(r.perPlatform.claude.all.input, 130);
  assert.deepEqual(r.perPlatform.claude.batches.map((b) => b.pillars.input), [100, 0, 0, 30]);
});

test("normal growth is unchanged", () => {
  const rows = [
    mkRow("2026-01-01T00:00:00Z", mk(10)),
    mkRow("2026-01-02T00:00:00Z", mk(25)),
    mkRow("2026-01-03T00:00:00Z", mk(60)),
  ];
  const r = computeBatchedWindowsFromRows(rows, T0 + 10 * DAY);
  assert.equal(r.perPlatform.claude.all.input, 60);
});

test("pillars have independent high-water marks", () => {
  const rows = [
    mkRow("2026-01-01T00:00:00Z", { input: 100, output: 50, cacheCreate: 0, cacheRead: 0 }),
    // input dips, output grows
    mkRow("2026-01-02T00:00:00Z", { input: 20, output: 80, cacheCreate: 0, cacheRead: 0 }),
    // input recovers below its high, output dips
    mkRow("2026-01-03T00:00:00Z", { input: 90, output: 60, cacheCreate: 0, cacheRead: 0 }),
  ];
  const all = computeBatchedWindowsFromRows(rows, T0 + 10 * DAY).perPlatform.claude.all;
  assert.equal(all.input, 100);
  assert.equal(all.output, 80);
});

test("counting_version change starts a new baseline and drops earlier batches", () => {
  const rows = [
    mkV("2026-10-13T00:00:00Z", mk(50_000), "devin", "devin-1"),
    mkV("2026-10-21T00:00:00Z", mk(53_700), "devin", "devin-1"),
    mkV("2026-12-18T00:00:00Z", mk(20_000), "devin", "devin-2"),
    mkV("2026-12-19T00:00:00Z", mk(21_000), "devin", "devin-2"),
  ];
  const d = computeBatchedWindowsFromRows(rows, new Date("2026-12-20T00:00:00Z").getTime()).perPlatform.devin;
  assert.equal(d.all.input, 21_000);
  assert.equal(d.batches.length, 2);
  assert.equal(d.batches[0].type, "reset_baseline");
  assert.equal(d.baselineDate, "2026-12-18T00:00:00Z");
  assert.equal(d.submissionCount, 4);
  assert.equal(d.ignoredCount, 0);
});

test("null -> version transition resets baseline; same version afterwards does not", () => {
  const rows = [
    mkRow("2026-10-13T00:00:00Z", mk(50_000), "devin"),
    mkRow("2026-10-21T00:00:00Z", mk(53_700), "devin"),
    mkV("2026-12-18T00:00:00Z", mk(20_000), "devin", "devin-2"),
    mkV("2026-12-19T00:00:00Z", mk(10_000), "devin", "devin-2"), // dip inside new series
    mkV("2026-12-20T00:00:00Z", mk(22_000), "devin", "devin-2"),
  ];
  const d = computeBatchedWindowsFromRows(rows, new Date("2026-12-21T00:00:00Z").getTime()).perPlatform.devin;
  assert.equal(d.all.input, 22_000);
});

test("counting_version reset is per platform", () => {
  const rows = [
    mkRow("2026-01-01T00:00:00Z", mk(100), "claude"),
    mkRow("2026-01-02T00:00:00Z", mk(150), "claude"),
    mkRow("2026-01-01T00:00:00Z", mk(500), "devin"),
    mkV("2026-01-02T00:00:00Z", mk(200), "devin", "devin-2"),
  ];
  const r = computeBatchedWindowsFromRows(rows, T0 + 10 * DAY);
  assert.equal(r.perPlatform.claude.all.input, 150);
  assert.equal(r.perPlatform.devin.all.input, 200);
  assert.equal(total(r.combined.all), 350);
});

test("stale null row after devin-2 is ignored (no reset, no high-water move)", () => {
  const rows = [
    mkRow("2026-10-13T00:00:00Z", mk(53_700), "devin"),
    mkV("2026-12-18T00:00:00Z", mk(20_000), "devin", "devin-2"),
    mkRow("2026-12-19T00:00:00Z", mk(54_000), "devin"), // old client, second device
    mkV("2026-12-20T00:00:00Z", mk(21_000), "devin", "devin-2"),
  ];
  const d = computeBatchedWindowsFromRows(rows, new Date("2026-12-21T00:00:00Z").getTime()).perPlatform.devin;
  assert.equal(d.all.input, 21_000);
  assert.equal(d.batches.length, 2);
  assert.equal(d.baselineDate, "2026-12-18T00:00:00Z");
});

test("alternating clients reset only once", () => {
  const rows = [
    mkRow("2026-12-01T00:00:00Z", mk(50_000), "devin"),
    mkV("2026-12-02T00:00:00Z", mk(20_000), "devin", "devin-2"),
    mkRow("2026-12-03T00:00:00Z", mk(50_500), "devin"),
    mkV("2026-12-04T00:00:00Z", mk(20_500), "devin", "devin-2"),
    mkRow("2026-12-05T00:00:00Z", mk(51_000), "devin"),
    mkV("2026-12-06T00:00:00Z", mk(22_000), "devin", "devin-2"),
  ];
  const d = computeBatchedWindowsFromRows(rows, new Date("2026-12-07T00:00:00Z").getTime()).perPlatform.devin;
  assert.equal(d.all.input, 22_000);
  assert.equal(d.submissionCount, 4);
  assert.equal(d.ignoredCount, 2);
});

test("a later new version still resets after a stale row", () => {
  const rows = [
    mkV("2026-12-01T00:00:00Z", mk(20_000), "devin", "devin-2"),
    mkRow("2026-12-02T00:00:00Z", mk(50_000), "devin"),
    mkV("2026-12-03T00:00:00Z", mk(9_000), "devin", "devin-3"),
  ];
  const d = computeBatchedWindowsFromRows(rows, new Date("2026-12-04T00:00:00Z").getTime()).perPlatform.devin;
  assert.equal(d.all.input, 9_000);
});

test("reset baseline counts toward all but not 90d; later deltas count toward 90d", () => {
  const rows = [
    mkRow("2026-10-13T00:00:00Z", mk(53_700), "devin"),
    mkV("2026-12-18T00:00:00Z", mk(20_000), "devin", "devin-2"),
    mkV("2026-12-19T00:00:00Z", mk(21_000), "devin", "devin-2"),
  ];
  const d = computeBatchedWindowsFromRows(rows, new Date("2026-12-20T00:00:00Z").getTime()).perPlatform.devin;
  assert.equal(d.all.input, 21_000);
  assert.equal(d["90d"].input, 1_000);
});
