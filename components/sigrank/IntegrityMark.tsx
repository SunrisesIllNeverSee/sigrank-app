/**
 * components/sigrank/IntegrityMark.tsx — the small green shield pill
 * "checked · <window>" for board and leaderboard rows.
 *
 * SHIPS OFF: callers must gate on integrityMarkEnabled() (lib/flags.ts,
 * flag `integrity_mark`, default off) because the mark is only meaningful once
 * the false-alarm rate on real operators is known. Show-only: it never hides,
 * reorders or ranks rows, and says nothing about flags: detail lives on the
 * profile. Renders nothing without a window.
 */

import { integrityWindowLabel } from "@/lib/integrity/model";

// Profile token --pv2-up (literal fallback: the board is outside the .pv2 scope).
const UP = "var(--pv2-up, #34d399)";

export function IntegrityMark({ window: win }: { window?: string | null }) {
  if (!win) return null;
  const label = integrityWindowLabel(win);
  return (
    <span
      data-testid="integrity-mark"
      role="img"
      aria-label={`integrity checked, ${win}`}
      title={`Signed integrity checks ran (${label}). Detail is on the profile.`}
      style={{
        marginLeft: 6,
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "0 7px",
        borderRadius: 999,
        color: UP,
        background: `color-mix(in srgb, ${UP} 12%, transparent)`,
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
