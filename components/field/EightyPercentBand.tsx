/**
 * EightyPercentBand — Yield histogram with the 10th to 90th percentile band.
 *
 * Inline SVG drawn from public/data/study-yield-distribution.json, so the
 * bars, the band and the caption always describe the same rows.
 */

import study from "@/public/data/study-yield-distribution.json";
import { STUDY_MEDIAN_YIELD } from "@/lib/stats/registry";

const W = 800;
const H = 300;
const PAD = 32;
const SIDE = 48; // room for the widest axis label

const { percentiles, histogram, observations } = study.chart_cohort;
const { min, max, counts } = histogram;
const rows = observations.toLocaleString("en-US");
const num = (v: number) => v.toLocaleString("en-US", { maximumSignificantDigits: 3 });

export default function EightyPercentBand() {
  const peak = Math.max(...counts);
  const plot = W - 2 * SIDE;
  const x = (log: number) => SIDE + ((log - min) / (max - min)) * plot;
  const barW = plot / counts.length;
  const edge = (i: number) => 10 ** (min + (i * (max - min)) / counts.length);
  const from = x(Math.log10(percentiles.p10));
  const to = x(Math.log10(percentiles.p90));
  const ticks = Array.from({ length: (max - min) / 2 + 1 }, (_, i) => min + i * 2);

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-hidden rounded-lg border border-bg-border bg-bg-surface p-3">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full"
          role="img"
          aria-label={`Histogram of Yield on a log scale for ${rows} study rows. 80% fall between ${percentiles.p10.toFixed(2)} and ${percentiles.p90.toFixed(2)}.`}
        >
          <rect x={from} y={28} width={to - from} height={H - 28 - PAD} className="fill-gold/15" />
          <text x={(from + to) / 2} y={18} textAnchor="middle" className="fill-text-secondary font-mono text-[13px]">
            80% of rows
          </text>
          {counts.map((c, i) => {
            const h = (c / peak) * (H - 40 - PAD);
            return (
              <rect key={i} x={SIDE + i * barW + 1} y={H - PAD - h} width={barW - 2} height={h} className="fill-gold/70">
                <title>{`Yield ${num(edge(i))} to ${num(edge(i + 1))}: ${c} rows`}</title>
              </rect>
            );
          })}
          <line x1={SIDE} x2={W - SIDE} y1={H - PAD} y2={H - PAD} className="stroke-bg-border" />
          {ticks.map((t) => (
            <text key={t} x={x(t)} y={H - 12} textAnchor="middle" className="fill-text-muted font-mono text-[12px]">
              {(10 ** t).toLocaleString("en-US", { maximumFractionDigits: 6 })}
            </text>
          ))}
        </svg>
      </div>
      <p className="text-xs text-text-muted">
        80% of the {rows} study rows shown have a yield between{" "}
        <span className="font-mono text-gold">{percentiles.p10.toFixed(2)}</span> and{" "}
        <span className="font-mono text-gold">{percentiles.p90.toFixed(2)}</span>. The
        chart covers the July 13, 2026 rows that the source screen did not flag and
        that have a yield above zero. The study median of{" "}
        <span className="font-mono text-gold">{STUDY_MEDIAN_YIELD.value.toFixed(2)}</span>{" "}
        covers {STUDY_MEDIAN_YIELD.observations.toLocaleString("en-US")} operators,
        after input-share outliers are also separated.
      </p>
    </div>
  );
}
