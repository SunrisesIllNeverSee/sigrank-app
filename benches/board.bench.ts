/**
 * benches/board.bench.ts — the pure JS work behind every board page and the
 * leaderboard APIs: pick one snapshot row per operator (selectLegacy), join
 * and rank them (assembleLeaderboard), then project the live board payload.
 * The corpus is synthetic and seeded, sized like the production field.
 */

import { test } from "vitest";

import type { BoardParams, DbMetricSnapshot, DbOperator } from "@/lib/board/mappers";
import { selectLegacy, selectSqlModel } from "@/lib/board/selection";
import { assembleLeaderboard } from "@/lib/board/assemble";
import { projectLiveBoard } from "@/lib/board/live-projection";
import { toEntry } from "@/lib/board/to-entry";

const N_OPERATORS = 2000;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const hex = (n: number, len: number) => n.toString(16).padStart(len, "0");
const uuid = (n: number) => `${hex(n, 8)}-0000-4000-8000-${hex(n * 7919, 12)}`;

const WINDOWS = ["7d", "30d", "90d", "all_time"] as const;
const PLATFORMS = ["multi", "claude", "codex", null, "pi"] as const;
const DATES = [
  "2026-11-14", "2026-11-13", "2026-11-12", "2026-11-05",
  "2026-10-30", "2026-10-01", "2026-08-01",
];

function buildCorpus(nOps: number, seed: number) {
  const r = rng(seed);
  const ops: DbOperator[] = [];
  const snaps: DbMetricSnapshot[] = [];
  let id = 1;
  for (let i = 1; i <= nOps; i++) {
    ops.push({
      operator_id: uuid(i),
      codename: `signal-${hex(i * 2654435761, 10).slice(-10)}`,
      display_name: `Op ${i}`,
      claimed: r() < 0.6,
      claimed_at: "2026-01-01T00:00:00Z",
      current_supporter_tier: null,
      verification_status: "verified",
      primary_domain: i % 3 === 0 ? "claude" : "codex",
      account_age_days: 100,
      total_messages_lifetime: 1000,
      handle: `op${i}`,
      avatar_url: null,
      bio: null,
      links: null,
      location: null,
      profile_visibility: "public",
      status: "active",
    } as DbOperator);
    const nRows = 1 + Math.floor(r() * 9);
    for (let k = 0; k < nRows; k++) {
      const eligible = r() > 0.12;
      snaps.push({
        metric_snapshot_id: uuid(100_000 + id++),
        operator_id: uuid(i),
        snapshot_date: DATES[Math.floor(r() * DATES.length)],
        window_type: WINDOWS[Math.floor(r() * WINDOWS.length)],
        platform: PLATFORMS[Math.floor(r() * PLATFORMS.length)],
        compression_ratio: 1,
        prompt_complexity: 1,
        cross_thread: 1,
        session_depth: 1,
        token_throughput: 100,
        signa_rate: 1,
        sdot_score: 1,
        sdrm_score: 1,
        signal_force: 1,
        drift_ratio: 0.5,
        class_tier: "POWER I",
        movement_24h: Math.floor(r() * 7) - 3,
        movement_7d: Math.floor(r() * 21) - 10,
        ruleset_version: "v1",
        input_tokens: eligible ? 50_000 + Math.floor(r() * 5_000_000) : 0,
        output_tokens: 100_000 + Math.floor(r() * 50_000_000),
        cache_creation_tokens: Math.floor(r() * 500_000_000),
        cache_read_tokens: 1_000_000 + Math.floor(r() * 20_000_000_000),
        account_age_days: 100,
        total_messages: 1000,
      } as DbMetricSnapshot);
    }
  }
  // PostgREST hands the legacy path newest-first.
  snaps.sort((a, b) => (a.snapshot_date > b.snapshot_date ? -1 : a.snapshot_date < b.snapshot_date ? 1 : 0));
  return { ops, snaps };
}

const { ops, snaps } = buildCorpus(N_OPERATORS, 42);
const opById = new Map(ops.map((o) => [o.operator_id, o]));
const pctById = new Map(ops.map((o, i) => [o.operator_id, (i * 13) % 100]));
const claimedIds = new Set(ops.filter((o) => o.claimed).map((o) => o.operator_id));

// The params /board/[window] and the live-board API use.
const boardParams = (window: string): BoardParams => ({
  window,
  windowFilter: window !== "all_time",
  operatorTotal: true,
  claimedOnly: true,
  mode: "all",
});
// /api/v1/leaderboard with the platform split.
const perPlatformParams: BoardParams = { window: "30d", windowFilter: true, perPlatform: true };

// Local references: calls through imported bindings go through the module
// runner's export getters, which would add overhead to every iteration.
const _selectLegacy = selectLegacy;
const _selectSqlModel = selectSqlModel;
const _assembleLeaderboard = assembleLeaderboard;
const _projectLiveBoard = projectLiveBoard;
const _toEntry = toEntry;

function leaderboard(params: BoardParams) {
  const sel = _selectLegacy(snaps, params);
  return _assembleLeaderboard(sel.snapRows, sel.platformsByOperator, opById, pctById, params);
}

const rows30d = leaderboard(boardParams("30d"));
if (rows30d.length === 0) throw new Error("bench corpus produced an empty board");

test("board", async ({ bench }) => {
  await bench("selectLegacy board 30d", () => {
    _selectLegacy(snaps, boardParams("30d"));
  }).run();

  await bench("selectSqlModel board 30d", () => {
    _selectSqlModel(snaps, boardParams("30d"), claimedIds);
  }).run();

  await bench("getLeaderboard pipeline board 30d", () => {
    leaderboard(boardParams("30d"));
  }).run();

  await bench("getLeaderboard pipeline board all_time", () => {
    leaderboard(boardParams("all_time"));
  }).run();

  await bench("getLeaderboard pipeline perPlatform 30d", () => {
    leaderboard(perPlatformParams);
  }).run();

  await bench("projectLiveBoard 30d", () => {
    _projectLiveBoard(rows30d, [], "30d", { generatedAt: "2026-11-14T00:00:00.000Z" });
  }).run();

  await bench("toEntry 30d", () => {
    rows30d.map(_toEntry);
  }).run();
});
