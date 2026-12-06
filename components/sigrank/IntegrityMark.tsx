/**
 * components/sigrank/IntegrityMark.tsx — the small shield pill
 * "checked · <window>" for board and leaderboard rows.
 *
 * SHIPS OFF: callers must gate on integrityMarkEnabled() (lib/flags.ts,
 * flag `integrity_mark`, default off) because the mark is only meaningful once
 * the false-alarm rate on real operators is known. Show-only: it never hides,
 * reorders or ranks rows. Green only when the block carries no flags; with flags
 * it is a neutral shield (a flag means worth a look, not cheating) and the
 * aria-label says how many. Detail lives on the profile. Renders nothing
 * without a window.
 */

import { integrityWindowLabel } from "@/lib/integrity/model";

// Profile token --pv2-up (literal fallback: the board is outside the .pv2 scope).
const UP = "var(--pv2-up, #34d399)";
const NEUTRAL = "rgb(var(--text-muted))";

export function IntegrityMark({
  window: win,
  flags,
}: {
  window?: string | null;
  flags?: number | null;
}) {
  if (!win) return null;
  const flagged = typeof flags === "number" && flags > 0;
  const label = integrityWindowLabel(win);
  const color = flagged ? NEUTRAL : UP;
  return (
    <span
      data-testid="integrity-mark"
      data-tone={flagged ? "neutral" : "clean"}
      role="img"
      aria-label={
        flagged
          ? `integrity checked, ${win}, ${flags} ${flags === 1 ? "flag" : "flags"} to look at`
          : `integrity checked, ${win}`
      }
      title={`Signed integrity checks ran (${label}). Detail is on the profile.`}
      style={{
        marginLeft: 6,
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "0 7px",
        borderRadius: 999,
        color,
        background: flagged
          ? "rgb(var(--bg-elevated))"
          : `color-mix(in srgb, ${UP} 12%, transparent)`,
        fontSize: 10,
        fontWeight: 600,
        letterSpacing: "0.02em",
        verticalAlign: "middle",
        whiteSpace: "nowrap",
      }}
    >
      <svg width="10" height="11" viewBox="0 0 10 11" aria-hidden>
        <path d="M5 .5 9 2v3.2c0 2.4-1.7 4.3-4 5.3C2.7 9.5 1 7.6 1 5.2V2z" fill="none" stroke="currentColor" />
        <path d="m3.2 5.4 1.3 1.3 2.4-2.6" fill="none" stroke="currentColor" />
      </svg>
      checked · {win}
    </span>
  );
}
