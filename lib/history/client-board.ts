/**
 * lib/history/client-board.ts — trims the frozen July 31 board to the fields
 * the /board/history island actually reads before it is serialized into the
 * client component payload (the RSC stream). The snapshot file and parse.ts are
 * untouched (the integrity tests still pin the full rows); only the copy handed
 * to the client island drops columns no component renders, filters or sorts by.
 * Relative imports only: node --test loads this file directly.
 */

import type { HistoricalBoard, HistoricalEntry } from "./types.ts";

/** Fields present on archived rows that no history component reads. */
export const UNUSED_CLIENT_FIELDS = [
  "scaleV",
  "snRatio",
  "messageVolume",
  "sessionDepth",
  "promptComplexity",
  "threadsRecalled",
  "compositeScore",
  "primaryDomain",
] as const satisfies readonly (keyof HistoricalEntry)[];

export function toClientBoard(board: HistoricalBoard): HistoricalBoard {
  return {
    meta: board.meta,
    entries: board.entries.map((e) => {
      const copy: HistoricalEntry = { ...e };
      for (const k of UNUSED_CLIENT_FIELDS) delete copy[k];
      return copy;
    }),
  };
}
