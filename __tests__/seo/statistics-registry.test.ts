/** The registry is the record of what each published statistic describes. */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import registry from "@/public/data/statistics-registry.json";
import fieldAnalysis from "@/public/data/field-analysis.json";
import study from "@/public/data/study-yield-distribution.json";
import { STUDY_FIELD } from "@/lib/stats/operator-counts";
import { liveBoardMedianYield } from "@/lib/board/public-numbers";

const stat = (id: string) => registry.statistics.find((s) => s.id === id)!;
const read = (path: string) => readFileSync(path, "utf8");

describe("statistics registry", () => {
  it("gives every figure its metric, dataset, population, date, lineage and pages", () => {
    const ids = registry.statistics.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of registry.statistics) {
      for (const field of ["metric", "calculation", "dataset", "dataset_version", "population", "inclusion_criteria", "scoring_window", "observed_on", "source_and_lineage"] as const) {
        expect(s[field], `${s.id}.${field}`).toBeTruthy();
      }
      expect(s.publication_locations.length, s.id).toBeGreaterThan(0);
      expect(s.value === null, s.id).toBe(s.status === "live");
    }
  });

  it("matches the study files the pages read", () => {
    expect(stat("study-median-yield").value).toBe(fieldAnalysis.meta.medians.yield);
    expect(stat("study-median-leverage").value).toBe(fieldAnalysis.meta.medians.leverage);
    expect(stat("study-median-yield-all-rows").value).toBe(study.all_rows.median);
    expect(stat("study-max-yield").value).toBe(study.all_rows.max);
    expect(stat("study-chart-percentiles").value).toEqual(study.chart_cohort.percentiles);
    expect(stat("study-rows").value).toBe(study.rows);
    expect(stat("study-distinct-operators").value).toBe(STUDY_FIELD.uniqueOperators);
  });

  it("draws the histogram from every row of its cohort", () => {
    const { histogram, observations } = study.chart_cohort;
    expect(histogram.counts.reduce((a, b) => a + b, 0)).toBe(observations);
  });

  it("recomputes the July 31 archive figures", () => {
    const board = JSON.parse(read("data/history/board-all_time-2026-07-31.json"));
    const yields: number[] = board.entries
      .map((e: { yield_: number | null }) => e.yield_)
      .filter((y: number | null) => y !== null)
      .sort((a: number, b: number) => a - b);
    const mid = (yields.length - 1) / 2;
    const median = (yields[Math.floor(mid)] + yields[Math.ceil(mid)]) / 2;
    const entry = stat("archive-median-yield");
    expect(board.entries.length).toBe(entry.sample_size);
    expect(yields.length).toBe(entry.valid_observations);
    expect(median).toBeCloseTo(entry.value as number, 4);
    expect(yields.at(-1)).toBeCloseTo(stat("archive-max-yield").value as number, 1);
  });

  it("keeps a test record's Yield off the study page", () => {
    expect(read("app/field/page.tsx")).not.toContain("18,436");
  });

  it("returns no live median when no row has a Yield", () => {
    expect(liveBoardMedianYield([])).toBeNull();
  });
});
