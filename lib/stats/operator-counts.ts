/**
 * lib/stats/operator-counts.ts — one source for every operator count the site
 * displays, each with the label that says which population it counts.
 *
 * Four different populations are published. They are all correct; they are
 * not the same number and must never be shown without their label:
 *
 *   study    the July 13, 2026 scrape published on Zenodo (fixed)
 *   archive  the original board as frozen on July 31, 2026 (fixed; the count
 *            is read from data/history/manifest.json, the archive's own record)
 *   live     claimed operators ranked on the live board (changes; passed in)
 *   tracked  every active operator record in the database, unclaimed seed
 *            records included (changes; passed in from system_stats)
 *
 * This module only labels displayed counts. It does not select, score or rank
 * anything. Dependency-free and safe to import from server and client code.
 */

import manifest from "@/data/history/manifest.json";

const n = (v: number) => v.toLocaleString("en-US");

/** The study cohort: Zenodo DOI 10.5281/zenodo.21900519, v3.1. Fixed. */
export const STUDY_FIELD = {
  /** Leaderboard rows in the scrape and the published dataset. */
  operators: 1628,
  /** Distinct operators in those rows: one is listed twice (ranks 700 and 701). */
  uniqueOperators: 1627,
  platforms: 17,
  models: 3304,
  /** Day the public leaderboard was scraped. */
  collectedOn: "2026-07-13",
  doi: "10.5281/zenodo.21900519",
} as const;

/** The frozen July 31, 2026 board shown at /board/history. Fixed. */
export const ARCHIVE_BOARD = {
  operators: manifest.total_operators,
  frozenOn: manifest.generated_at.slice(0, 10),
  path: "/board/history",
} as const;

/** "1,628 operators in the July 2026 study" */
export function studyCountLabel(): string {
  return `${n(STUDY_FIELD.operators)} operators in the July 2026 study`;
}

/** "1,642 operators on the frozen July 31, 2026 board" */
export function archiveCountLabel(): string {
  return `${n(ARCHIVE_BOARD.operators)} operators on the frozen July 31, 2026 board`;
}

/** "22 claimed operators ranked on the live board" */
export function liveBoardCountLabel(count: number): string {
  return `${n(count)} claimed ${count === 1 ? "operator" : "operators"} ranked on the live board`;
}

/** "1,662 active operator records tracked in total (unclaimed seed records included)" */
export function trackedCountLabel(count: number): string {
  return `${n(count)} active operator records tracked in total (unclaimed seed records included)`;
}
