/**
 * components/profile-v2/IntegrityPanel.tsx — Tokenpull Integrity status block
 * on the operator profile (Submissions tab).
 *
 * A status block, not a metric: never scored, ranked or folded into the board.
 * Matrix: rows = checks (iterated generically; label map with fallback),
 * columns = the windows present (7d, 30d, 90d, all), one cell per check x window:
 * a tick when flags is 0, the flag count when above 0 (amber, never red: a flag
 * means worth a look), a dash when the check did not run or the window lacks it.
 * Scores sit in each cell's title and aria-label so nothing relies on color.
 * Renders nothing when there is no block.
 */

import Link from "next/link";
import {
  integrityCheckLabel,
  integrityWindowLabel,
  compareIntegrityWindows,
  type IntegrityCheckResult,
  type IntegrityEntry,
} from "@/lib/integrity/model";

// Profile tokens (--pv2-*, defined on .pv2 in OverviewView). The Submissions tab
// may sit outside that scope, so the literal values are the fallbacks.
const UP = "var(--pv2-up, #34d399)";
const FLAG = "var(--pv2-orange, #FF9A3C)";
const OFF = "rgb(var(--text-dim))";

type Status = "ok" | "flag" | "off";
const statusOf = (c: IntegrityCheckResult | undefined): Status =>
  !c || c.flags === null ? "off" : c.flags > 0 ? "flag" : "ok";
const COLOR: Record<Status, string> = { ok: UP, flag: FLAG, off: OFF };

function fmtScore(score: number | null): string {
  if (score === null) return "";
  return Number.isInteger(score) ? String(score) : score.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

function cellLabel(name: string, win: string, c: IntegrityCheckResult | undefined): string {
  const head = `${integrityCheckLabel(name)}, ${integrityWindowLabel(win)}`;
  if (!c || c.flags === null) return `${head}: not run`;
  const flags = `${c.flags} ${c.flags === 1 ? "flag" : "flags"}`;
  const score = c.score === null ? "" : `, score ${fmtScore(c.score)}`;
  return `${head}: ${flags}${score}`;
}

function fmtDate(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "—" : new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

export function IntegrityPanel({ entries }: { entries: IntegrityEntry[] }) {
  if (!entries || entries.length === 0) return null;

  const cols = [...entries].sort((a, b) => compareIntegrityWindows(a.block.window, b.block.window));
  const names: string[] = [];
  for (const { block } of cols) {
    for (const n of Object.keys(block.checks)) if (!names.includes(n)) names.push(n);
  }
  const newest = cols.reduce((a, b) => (Date.parse(b.submittedAt) > Date.parse(a.submittedAt) ? b : a));

  return (
    <section
      aria-labelledby="integrity-heading"
      data-testid="integrity-panel"
      className="mt-6 flex flex-col gap-4 rounded-[10px] border border-bg-border bg-bg-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3
          id="integrity-heading"
          className="font-mono text-xs uppercase tracking-[0.14em] text-text-dim"
        >
          Integrity checks
        </h3>
        <Link
          href="/methodology#integrity"
          className="font-mono text-xs text-text-muted underline underline-offset-2 hover:text-text-secondary"
        >
          What this means
        </Link>
      </div>
      <p className="font-sans text-xs leading-relaxed text-text-muted">
        Evidence from the operator&rsquo;s own machine, signed with the snapshot.
        A flag means worth a look, not cheating. Counts and scores only.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[320px] border-separate border-spacing-1 font-mono text-xs sm:border-spacing-1.5">
          <thead>
            <tr className="text-text-dim">
              <th scope="col" className="text-left font-normal">
                <span className="sr-only">Check</span>
              </th>
              {cols.map(({ block }) => (
                <th
                  key={block.window}
                  scope="col"
                  data-testid={`integrity-window-${block.window}`}
                  className="w-14 text-center font-normal sm:w-24"
                >
                  {block.window}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {names.map((n) => (
              <tr key={n}>
                <th scope="row" className="pr-2 text-left font-normal text-text-secondary sm:pr-3">
                  {integrityCheckLabel(n)}
                </th>
                {cols.map(({ block }) => {
                  const c = block.checks[n];
                  const st = statusOf(c);
                  const col = COLOR[st];
                  const label = cellLabel(n, block.window, c);
                  return (
                    <td
                      key={block.window}
                      title={label}
                      aria-label={label}
                      data-status={st}
                      className="h-9 rounded-md text-center align-middle"
                      style={{
                        background: `color-mix(in srgb, ${col} ${st === "off" ? 8 : 16}%, transparent)`,
                        border: `1px solid color-mix(in srgb, ${col} 45%, transparent)`,
                        color: col,
                      }}
                    >
                      {st === "off" ? "—" : st === "ok" ? "✓" : c!.flags}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px] text-text-muted">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: UP }} />clean</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: FLAG }} />flags: worth a look</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: OFF }} />not run</span>
        <span className="sm:ml-auto" data-testid="integrity-footer">
          v{newest.block.version} · {newest.block.hash.slice(0, 8)} · {fmtDate(newest.submittedAt)}
        </span>
      </div>
    </section>
  );
}
