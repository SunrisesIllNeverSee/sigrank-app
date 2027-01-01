/**
 * lib/stats/registry.ts — typed access to the statistics registry
 * (public/data/statistics-registry.json), the one record of which population
 * each published median, count and percentile describes.
 *
 * Fixed figures are read from here. Live ones carry a null value and are
 * computed where their source_and_lineage says. Labels only: nothing here
 * selects, scores or ranks.
 */

import registry from "@/public/data/statistics-registry.json";

export const STATISTICS = registry.statistics;
export const STATISTICS_REGISTRY_PATH = "/data/statistics-registry.json";

const n = (v: number) => v.toLocaleString("en-US");

function fixed(id: string): { value: number; observations: number; observedOn: string } {
  const s = STATISTICS.find((x) => x.id === id);
  if (!s || typeof s.value !== "number" || s.valid_observations === null) {
    throw new Error(`statistics registry: no fixed value for ${id}`);
  }
  return { value: s.value, observations: s.valid_observations, observedOn: s.observed_on };
}

export const STUDY_MEDIAN_YIELD = fixed("study-median-yield");
export const STUDY_MAX_YIELD = fixed("study-max-yield");

/** "July 2026 study median Yield: 1.68 (1,498 operators after outliers are separated)" */
export const STUDY_MEDIAN_LABEL =
  `July 2026 study median Yield: ${STUDY_MEDIAN_YIELD.value.toFixed(2)} ` +
  `(${n(STUDY_MEDIAN_YIELD.observations)} operators after outliers are separated)`;

/** "Live board median Yield: 79.40 (21 claimed operators, all-time, data as of 2027-01-01)" */
export function liveMedianLabel(m: { value: number; operators: number; asOf?: string | null }): string {
  const value = m.value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `Live board median Yield: ${value} (${n(m.operators)} claimed operators, all-time${m.asOf ? `, data as of ${m.asOf}` : ""})`;
}

/** Names the cohort behind the /sigrank and Four Degrees "average user" column. */
export function trackedCohortLabel(operators?: number | null): string {
  return `${operators ? `${n(operators)} ` : ""}tracked operators, unclaimed profiles included, statistical outliers screened out`;
}
