/**
 * components/sigrank/IntegrityMark.tsx — the small "integrity checked · <window>"
 * mark for board and leaderboard rows.
 *
 * SHIPS OFF: callers must gate on integrityMarkEnabled() (lib/flags.ts,
 * flag `integrity_mark`, default off) because the mark is only meaningful once
 * the false-alarm rate on real operators is known. Show-only: it never hides,
 * reorders or ranks rows, and says nothing about flags — detail lives on the
 * profile. Renders nothing without a window.
 */

import { integrityWindowLabel } from "@/lib/integrity/model";

export function IntegrityMark({ window: win }: { window?: string | null }) {
  if (!win) return null;
  return (
    <span
      data-testid="integrity-mark"
      title="Signed integrity checks ran for this window. Detail is on the profile."
      style={{
        marginLeft: 6,
        padding: "0 5px",
        borderRadius: 4,
        background: "rgb(var(--bg-elevated))",
        border: "1px solid rgb(var(--bg-border))",
        color: "rgb(var(--text-muted))",
        fontSize: 9,
        fontWeight: 700,
        letterSpacing: "0.04em",
        verticalAlign: "middle",
        whiteSpace: "nowrap",
      }}
    >
      integrity checked · {integrityWindowLabel(win)}
    </span>
  );
}
