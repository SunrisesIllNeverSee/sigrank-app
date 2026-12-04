/**
 * components/profile-v2/IntegrityPanel.tsx — Tokenpull Integrity status block
 * on the operator profile (Submissions tab).
 *
 * A status block, not a metric: never scored, ranked or folded into the board.
 * Renders one card per window from the operator's latest signed block: each
 * check's label, flags and score, plus tool version + hash, window and the
 * submission time of the last run. Scores and counts only. Renders nothing when
 * there is no block (older submissions, other platforms, column/field absent).
 * A flag means "worth a look", not cheating.
 */

import Link from "next/link";
import {
  integrityCheckLabel,
  integrityWindowLabel,
  type IntegrityEntry,
} from "@/lib/integrity/model";

function fmtScore(score: number | null): string {
  if (score === null) return "—";
  return Number.isInteger(score) ? String(score) : score.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

function fmtDate(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "—" : new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

export function IntegrityPanel({ entries }: { entries: IntegrityEntry[] }) {
  if (!entries || entries.length === 0) return null;
  return (
    <section
      aria-labelledby="integrity-heading"
      data-testid="integrity-panel"
      className="mt-6 flex flex-col gap-3 rounded-lg border border-bg-border bg-bg-surface p-4"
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
      <div className="grid gap-4 md:grid-cols-2">
        {entries.map(({ block, submittedAt }) => (
          <div
            key={block.window}
            data-testid={`integrity-window-${block.window}`}
            className="flex flex-col gap-2 rounded-md border border-bg-border-subtle p-3"
          >
            <div className="flex items-baseline justify-between font-mono text-xs">
              <span className="text-text-primary">{integrityWindowLabel(block.window)}</span>
              <span className="text-text-muted">
                {block.flagCount} {block.flagCount === 1 ? "flag" : "flags"}
              </span>
            </div>
            <table className="w-full font-mono text-xs">
              <thead>
                <tr className="text-left text-text-dim">
                  <th scope="col" className="py-1 font-normal">Check</th>
                  <th scope="col" className="py-1 text-right font-normal">Flags</th>
                  <th scope="col" className="py-1 text-right font-normal">Score</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(block.checks).map(([name, c]) => (
                  <tr key={name} className="border-t border-bg-border-subtle text-text-secondary">
                    <td className="py-1">{integrityCheckLabel(name)}</td>
                    <td className="py-1 text-right">{c.flags === null ? "not run" : c.flags}</td>
                    <td className="py-1 text-right">{fmtScore(c.score)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="font-mono text-[11px] leading-relaxed text-text-muted">
              tokenpull-integrity {block.version} · {block.hash}
              <br />
              Last run {fmtDate(submittedAt)}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}
