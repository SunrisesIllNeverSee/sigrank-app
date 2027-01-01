/**
 * PercentileBands — the "Where am I?" percentile ladder.
 *
 * Yield thresholds as horizontal bars on a log scale, read from
 * public/data/study-yield-distribution.json.
 */

import study from "@/public/data/study-yield-distribution.json";
import { STUDY_MEDIAN_YIELD } from "@/lib/stats/registry";

const { percentiles, observations } = study.chart_cohort;
const LADDER = [
  { label: "Top 0.1%", value: percentiles.p999 },
  { label: "Top 1%", value: percentiles.p99 },
  { label: "Top 5%", value: percentiles.p95 },
  { label: "Top 10%", value: percentiles.p90 },
  { label: "Top 25%", value: percentiles.p75 },
  { label: "Median", value: percentiles.p50 },
];
const top = Math.log10(LADDER[0].value);
const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: v >= 1000 ? 0 : 2 });

export default function PercentileBands() {
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-bg-border bg-bg-surface p-4">
        <p className="mb-4 text-sm text-text-muted">
          Yield needed to reach each band, on a log scale, in the same{" "}
          {observations.toLocaleString("en-US")} rows from July 13, 2026 as the histogram above.
        </p>
        <ul className="flex flex-col gap-3">
          {LADDER.map((r) => (
            <li key={r.label} className="grid grid-cols-[5rem_1fr_5.5rem] items-center gap-3 font-mono text-sm">
              <span className="text-text-secondary">{r.label}</span>
              <span aria-hidden>
                <span className="block h-4 rounded-r bg-gold" style={{ width: `${(Math.log10(r.value) / top) * 100}%` }} />
              </span>
              <span className="text-right text-text-primary">{fmt(r.value)}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="text-center text-sm text-text-secondary">
        With input-share outliers also separated, the study median is{" "}
        <span className="font-mono font-bold text-gold">{STUDY_MEDIAN_YIELD.value.toFixed(2)}</span>{" "}
        across {STUDY_MEDIAN_YIELD.observations.toLocaleString("en-US")} operators.{" "}
        <a href="/signup" className="text-gold underline hover:text-text-primary">
          Sign up to see exactly where you land
        </a>
      </p>
    </div>
  );
}
