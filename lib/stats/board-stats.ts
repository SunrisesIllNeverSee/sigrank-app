/**
 * lib/stats/board-stats.ts — public aggregates over the board's own read.
 *
 * /api/v1/stats and the llms files take their Yield, token, platform and class
 * figures from here. The rows come from getLeaderboard: every operator with an
 * all-time record, one row each, in the same shared cache entry /sigrank reads.
 * Nothing here selects, scores or ranks.
 */

import { getLeaderboard, type LeaderboardRow } from "@/lib/board";
import type { BoardParams } from "@/lib/board/mappers";
import { isRealOperator } from "@/lib/marketing/top-operator-column";

/** All tracked operators, all-time, one row each. The key order is the cache key. */
export const TRACKED_BOARD: BoardParams = {
  window: "all_time",
  windowFilter: true,
  operatorTotal: true,
};

export interface BoardStats {
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_creation_tokens: number;
  total_cache_read_tokens: number;
  total_tokens: number;
  /** Same cohort and figure as the tracked median on /sigrank. */
  median_yield: number | null;
  median_yield_operator_count: number;
  average_yield: number;
  max_yield: number;
  yieldable_operator_count: number;
  platforms: Record<string, number>;
  platform_count: number;
  class_tiers: Record<string, number>;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function countBy(values: (string | null | undefined)[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const v of values) if (v) counts[v] = (counts[v] ?? 0) + 1;
  return counts;
}

/** Null when there are no rows, so an outage never reads as a real zero. */
export function boardStats(rows: LeaderboardRow[]): BoardStats | null {
  if (rows.length === 0) return null;
  let input = 0, output = 0, cacheCreation = 0, cacheRead = 0;
  for (const { telemetry: t } of rows) {
    input += t.fresh_input;
    output += t.output;
    cacheCreation += t.cache_create;
    cacheRead += t.cache_read;
  }
  const yieldOf = (r: LeaderboardRow) => r.snapshot.cascade?.yield_ ?? 0;
  const yields = rows.map(yieldOf).filter((y) => Number.isFinite(y) && y > 0);
  const cohort = rows.filter(isRealOperator);
  const platforms = countBy(rows.map((r) => r.operator.primary_domain));
  return {
    total_input_tokens: input,
    total_output_tokens: output,
    total_cache_creation_tokens: cacheCreation,
    total_cache_read_tokens: cacheRead,
    total_tokens: input + output + cacheCreation + cacheRead,
    median_yield: median(cohort.map(yieldOf)),
    median_yield_operator_count: cohort.length,
    average_yield: yields.length ? yields.reduce((a, b) => a + b, 0) / yields.length : 0,
    max_yield: yields.reduce((a, b) => Math.max(a, b), 0),
    yieldable_operator_count: yields.length,
    platforms,
    platform_count: Object.keys(platforms).length,
    class_tiers: countBy(rows.map((r) => r.snapshot.class_tier)),
  };
}

export async function getBoardStats(): Promise<BoardStats | null> {
  return boardStats(await getLeaderboard(TRACKED_BOARD));
}
