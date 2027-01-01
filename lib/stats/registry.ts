/**
 * lib/stats/registry.ts — cohort labels that go beside a published median.
 *
 * The record of what each published figure describes is
 * public/data/statistics-registry.json. Labels only: nothing here selects,
 * scores or ranks.
 */

/** Names the cohort behind the /sigrank and Four Degrees "average user" column. */
export function trackedCohortLabel(operators?: number | null): string {
  return `${operators ? `${operators.toLocaleString("en-US")} ` : ""}tracked operators, unclaimed profiles included, outliers and records with no cache writes left out`;
}
