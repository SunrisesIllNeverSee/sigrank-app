/**
 * lib/board/public-numbers.ts — the text surfaces (llms.txt, llms-full.txt)
 * read the live board from the SAME ranking scope the board page renders, and
 * print every count with the label that says what it counts.
 *
 * Before this module llms-full.txt built its "live board snapshot" from
 * /api/v1/leaderboard with no mode, which returns the 30-day full field
 * (unclaimed seed records included), so it named a different #1 than the
 * board. Nothing here selects, scores or ranks: it formats rows it is given.
 */

import type { BoardParams } from "@/lib/board/mappers";
import type { LeaderboardRow } from "@/lib/board/types";
import { isPublishedBoardRow } from "@/lib/board/published-row";
import { toEntry } from "@/lib/board/to-entry";
import { STUDY_MEDIAN_LABEL, liveMedianLabel } from "@/lib/stats/registry";
import {
  STUDY_FIELD,
  liveBoardCountLabel,
  studyCountLabel,
  trackedCountLabel,
} from "@/lib/stats/operator-counts";

/**
 * The ranking scope of /board/[window]: claimed operators, one row per
 * operator, mode "all"; only all_time reads without the window filter. The key
 * order is part of the contract (it is the shared cache key), and it matches
 * getLiveBoardInitialState in lib/board/live-projection.ts.
 */
export function liveBoardScope(windowEnum: string): BoardParams {
  return {
    window: windowEnum,
    windowFilter: windowEnum !== "all_time",
    operatorTotal: true,
    claimedOnly: true,
    mode: "all",
  };
}

const fixed = (v: number | null | undefined, digits: number, suffix = "") =>
  typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(digits)}${suffix}` : "—";

/** The live board median and how many operators it covers. Null when no row has a Yield. */
export function liveBoardMedianYield(rows: LeaderboardRow[]): { value: number; operators: number } | null {
  const yields = rows
    .filter(isPublishedBoardRow)
    .map((r) => r.snapshot.cascade?.yield_)
    .filter((y): y is number => typeof y === "number" && Number.isFinite(y))
    .sort((a, b) => a - b);
  if (yields.length === 0) return null;
  const mid = Math.floor(yields.length / 2);
  const value = yields.length % 2 === 0 ? (yields[mid - 1] + yields[mid]) / 2 : yields[mid];
  return { value, operators: yields.length };
}

/** The median lines both llms files print, each with its population. */
export function medianYieldLines(
  live: { rows: LeaderboardRow[]; asOf: string | null } | null,
  allSnapshots: number,
): string {
  const m = live && liveBoardMedianYield(live.rows);
  return [
    ...(m ? [`- ${liveMedianLabel({ ...m, asOf: live!.asOf })}`] : []),
    `- ${STUDY_MEDIAN_LABEL}`,
    ...(allSnapshots > 0
      ? [
          `- Median Yield of all stored all-time snapshot rows, unclaimed profiles included: ${allSnapshots.toFixed(2)}. One operator can have several rows, so this is not a median of operators.`,
        ]
      : []),
  ].join("\n");
}

/** One row of the board as the text surfaces print it. */
export interface BoardSnapshotLine {
  rank: number;
  name: string;
  classTier: string;
  yield_: number | null;
  leverage: number | null;
  velocity: number | null;
  platform: string;
}

/** The first `limit` rows of the board, in board order, as printable lines. */
export function boardSnapshotLines(rows: LeaderboardRow[], limit = 10): BoardSnapshotLine[] {
  return rows.slice(0, limit).map((row) => {
    const e = toEntry(row);
    return {
      rank: e.rank,
      name: e.anonId,
      classTier: e.signalClass || "—",
      yield_: e.yield_ ?? null,
      leverage: e.leverage ?? null,
      velocity: e.velocity ?? null,
      platform: row.platform ?? row.operator.primary_domain ?? "—",
    };
  });
}

/** Markdown table body for llms-full.txt. Empty string when there are no rows. */
export function boardSnapshotMarkdown(rows: LeaderboardRow[], limit = 10): string {
  return boardSnapshotLines(rows, limit)
    .map(
      (l) =>
        `| ${l.rank} | ${l.name} | ${l.classTier} | ${fixed(l.yield_, 2)} | ${fixed(l.leverage, 1, "×")} | ${fixed(l.velocity, 2)} | ${l.platform} |`,
    )
    .join("\n");
}

/**
 * The labeled count lines both llms files print. `live` is null while the
 * board data is unavailable; the line is then left out, never guessed.
 */
export function operatorCountLines(opts: {
  tracked: number;
  live: { count: number; asOf: string | null; top: BoardSnapshotLine | null } | null;
}): string[] {
  const lines: string[] = [];
  if (opts.live) {
    const asOf = opts.live.asOf ? `, data as of ${opts.live.asOf}` : "";
    lines.push(`- ${liveBoardCountLabel(opts.live.count)} (all-time${asOf})`);
    if (opts.live.top) {
      lines.push(
        `- Live board #1 (claimed operators, all-time): ${opts.live.top.name}, Yield ${fixed(opts.live.top.yield_, 2)}`,
      );
    }
  }
  lines.push(`- ${trackedCountLabel(opts.tracked)}`);
  lines.push(
    `- ${studyCountLabel()} (fixed dataset collected ${STUDY_FIELD.collectedOn}: ${STUDY_FIELD.platforms} platforms, ${STUDY_FIELD.models.toLocaleString("en-US")} models; DOI ${STUDY_FIELD.doi})`,
  );
  return lines;
}
