"use client";

import React from "react";
import type { LeaderboardRow } from "@/lib/board";
import {
  METRICS,
  TOKEN_METRICS,
  DISPLAY_RAW,
  DISPLAY_METRICS,
} from "@/lib/identity/canon-ids";
import { recordValue } from "@/lib/analytics/record-value";
import { isOutlierRow } from "@/lib/analytics/outlier-classify";
import { HallSubmissionRow } from "./HallSubmissionRow";
import { isIndexableLeaderboardRow, profileLinkRel } from "@/lib/seo/indexing-policy";

interface Props {
  /** Canonical metric id — token-era 'Y.xx' / raw 'T.xx' (live) or legacy 'M/C/E.xx'.
   *  Non-canon pseudo-keys (e.g. "throughput") are allowed when `name`/`ticker`
   *  overrides are supplied — the values still resolve via recordValue. */
  canonId: string;
  /** Rows already sorted by this metric (descending), top of the board first. */
  rows: LeaderboardRow[];
  /** Max rows to render (default 10 — the "top ten"). */
  limit?: number;
  /** Heading override for non-canon boards (e.g. Token Throughput). */
  name?: string;
  /** Sub-label override for non-canon boards. */
  ticker?: string;
  /** Workspace mode — row click selects the record for the right inspector.
   *  The profile link inside the row still navigates normally. */
  onSelect?: (row: LeaderboardRow, canonId: string) => void;
  /** operator_id of the currently selected row (workspace selection ring). */
  selectedId?: string | null;
}

/** Canonical display lookup so RAW (T.xx) headings resolve name/ticker too. */
const DISPLAY_BY_ID = Object.fromEntries(
  [...DISPLAY_RAW, ...DISPLAY_METRICS].map((d) => [d.id, d]),
);

/**
 * MetricTopTen — a single-metric leaderboard card for the Hall page. Server
 * component. Heading shows the metric name + canonical id; rows are rendered via
 * HallSubmissionRow (which carries the operator `claimed` flag).
 *
 * All values are treated as placeholders (mock fallback) unless an operator is a
 * verified, real row (isPlaceholder === false), in which case the value gets a
 * real canonical-id superscript.
 */
export function MetricTopTen({
  canonId,
  rows,
  limit = 10,
  name: nameProp,
  ticker: tickerProp,
  onSelect,
  selectedId,
}: Props) {
  // Token-era (Y.xx) resolves from TOKEN_METRICS; legacy ids from METRICS.
  const def = TOKEN_METRICS[canonId] ?? METRICS[canonId];
  // Heading name/ticker prefer the canonical display set (covers RAW T.xx too),
  // falling back to the TOKEN_METRICS/METRICS def, then the raw id.
  const name = nameProp ?? DISPLAY_BY_ID[canonId]?.name ?? def?.name ?? canonId;
  const ticker =
    tickerProp ?? DISPLAY_BY_ID[canonId]?.ticker ?? def?.ticker ?? canonId;
  // Retired operators (opt-out): exclude from Hall of Signal top-ten highlights.
  const top = rows.filter((r) => r.operator.status !== "retired").slice(0, limit);

  return (
    <section className="hall-metric-card rounded-md border border-bg-border bg-bg-surface p-4">
      <div className="hall-metric-heading mb-3 flex flex-col items-center gap-0.5 text-center">
        <h3 className="font-mono text-sm font-bold tracking-wide text-text-primary">
          {name}
        </h3>
        <span className="font-mono text-[10px] text-text-muted">{ticker}</span>
      </div>
      <div>
        {top.length === 0 ? (
          <p className="px-2 py-3 text-xs text-text-muted">
            No operators in this view.
          </p>
        ) : (
          top.map((row, i) => {
            const display = recordValue(row, canonId);
            const real = row.operator.isPlaceholder === false;
            const submission = (
              <HallSubmissionRow
                rank={i + 1}
                codename={row.operator.codename}
                displayName={row.operator.display_name}
                claimed={row.operator.claimed}
                classTier={row.snapshot.class_tier}
                platform={row.operator.primary_domain}
                value={display}
                canonId={canonId}
                isPlaceholder={!real}
                // Placeholder (seed-corpus) rows have no guaranteed live
                // profile — emitting href would mint dead /user/* links.
                // Real rows keep the profile link (SEARCH-RECOVERY D).
                href={real ? `/user/${row.operator.codename}` : undefined}
                hrefRel={real ? profileLinkRel(isIndexableLeaderboardRow(row)) : undefined}
                outlier={isOutlierRow(row)}
              />
            );
            if (!onSelect) {
              return <React.Fragment key={row.operator.operator_id}>{submission}</React.Fragment>;
            }
            return (
              <div
                key={row.operator.operator_id}
                role="button"
                tabIndex={0}
                className={
                  "ws-rowpick" +
                  (selectedId === row.operator.operator_id ? " on" : "")
                }
                onClick={() => onSelect(row, canonId)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(row, canonId);
                  }
                }}
              >
                {submission}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
