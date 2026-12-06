/**
 * components/live/rows.tsx — 1:1 JSX port of board.js `rows(mode)`,
 * `HEAD_METRICS` / `HEAD_RAW`, `spark`, `avatarCols` and the rank-cell
 * hover detail (`rtip`) from the frozen reference workspace (reference-v1).
 *
 * Verbatim behavior preserved:
 *   - metrics/raw column sets, `yv` + `tt1..tt3` top-3 heat classes
 *   - rank marks "▲" (ops view) / "◆" (outliers view) on rows 1–3
 *   - `∑` raw-volume sub-rank inside every rank cell
 *   - avatar color = `avatarCols[i % 7]` (position in the supplied field)
 *   - ✓ vchk iff verif is "verified"/"audited" — real verification_status
 *     bound by the projection (2C: replaces the reference's @-handle
 *     heuristic — the mark is never unconditional)
 *   - nc (non-compounding) rows render "—" for canonical cascade metrics;
 *     raw pillars still show real values (contract §11a)
 *
 * Production-parity deltas (owner checklist 2026-10-06, all additive):
 *   - thead carries a column-group super-header row (tr.grph): IDENTITY &
 *     SCALE / CASCADE YIELD / COMPOSITION & COST / ACTIVITY on the metrics
 *     head; RAW TOKEN PILLARS replaces CASCADE YIELD on the raw head —
 *     same boundaries as LeaderboardTable.tsx's two theads.
 *   - every column header gets a mono-glyph icon (Υ/⚙/⚡/▲/✧/∑/$/…) + an
 *     hc-* palette color class; labels adopt prod's `<icon> LABEL` order
 *     (reference "YIELD Υ" → "Υ YIELD").
 *   - BoardHead accepts OPTIONAL sort wiring (sortKey/sortDir/onSort);
 *     sortable columns map to the utils.ts SORT_KEY names. Without onSort
 *     the head renders static — the workspace's <BoardHead mode=…> call
 *     is unchanged until sorting is wired.
 *   - ∑ TOTAL cell gains the I·O·W·R pillar sub-line (o.pillars, null on
 *     nc rows) and the operator cell gains the `◍ location` tertiary
 *     line — both fields populated by the WS-2 projection.
 *
 * Pure presentational module — no "use client"; state lives in
 * LiveBoardWorkspace.
 */
import { memo } from "react";
import { avatarAlt } from "@/lib/ui/avatar-alt";
import { WorkflowMark } from "@/components/profile-v2/WorkflowMark";
import "./board-cols.css";
import { PixelBadge, badgeForPct, BADGE_LABELS, type PixelBadgeName } from "./PixelBadge";
import type { LiveOperator } from "@/lib/board/live-types";
import { profileLinkRel } from "@/lib/seo/indexing-policy";
import { IntegrityMark } from "@/components/sigrank/IntegrityMark";
import {
  avatarStyle,
  isVerifiedOp,
  sparkGeom,
  tc,
  type TopSets,
} from "./utils";

export type ViewMode = "ops" | "out";
export type ColMode = "metrics" | "raw";

/** Exact-rate token throughput tooltip on the ∑ TOTAL cell — the pre-2B
 *  board's exact-calendar rates (processed/output per day) surfaced without
 *  changing the reference column set. */
const throughputTip = (o: LiveOperator): string | undefined =>
  o.ptpd
    ? `throughput ${o.ptpd} processed · ${o.otpd ?? "—"} output`
    : undefined;

/* ---------- spark (board.js) ---------- */
export function Sparkline({
  arr,
  w = 56,
  h = 18,
}: {
  arr: number[];
  w?: number;
  h?: number;
}) {
  const g = sparkGeom(arr, w, h);
  return (
    <svg className="spark" width={w} height={h} aria-hidden>
      {g && (
        <polyline
          points={g.points}
          fill="none"
          stroke={g.up ? "var(--up)" : "var(--dn)"}
          strokeWidth={1.4}
        />
      )}
    </svg>
  );
}

/* ---------- thead (board.js HEAD_METRICS / HEAD_RAW + production delta) --
   The reference's flat label row is preserved as the SECOND thead row; a
   first row now carries the production column-group super-headers
   (LeaderboardTable.tsx: IDENTITY & SCALE / CASCADE YIELD / COMPOSITION &
   COST / ACTIVITY — the raw head swaps the middle band to RAW TOKEN
   PILLARS, same as prod's raw thead). Every column renders a mono-glyph
   icon + an hc-* palette class (board-cols.css). Sortable columns map to
   the SORT_KEY names in utils.ts; the wiring is opt-in via props. */
interface HeadCol {
  /** Mono-glyph icon chip (prod convention: Υ YIELD, ⚡ VEL, $ /1M…). */
  icon: string;
  /** Header label text (icon excluded — see `<icon> LABEL` ordering). */
  label: string;
  /** hc-* palette class from board-cols.css. */
  cls: string;
  /** Left-aligned cell (the reference's `className="l"` slots). */
  l?: boolean;
  /** SORT_KEY name when the column is sortable; absent = static. */
  k?: string;
  /** Hover tooltip. */
  tip?: string;
  /** Optional dedicated Wiki entry for a measured metric. */
  href?: string;
  /** Frozen identity column (board-cols.css .pin-*) — stays put while the
   *  metric columns scroll underneath on horizontal scroll. */
  pin?: "rank" | "op" | "trend";
}

interface HeadGroup {
  label: string;
  span: number;
  /** Accent-tint the group label (CASCADE YIELD — the rank-metric band). */
  ac?: boolean;
}

const HEAD_GROUPS: Record<ColMode, HeadGroup[]> = {
  metrics: [
    { label: "IDENTITY & SCALE", span: 6 },
    { label: "CASCADE YIELD", span: 5, ac: true },
    { label: "COMPOSITION & COST", span: 3 },
    { label: "ACTIVITY", span: 1 },
  ],
  raw: [
    { label: "IDENTITY", span: 3 },
    { label: "RAW TOKENS & THROUGHPUT", span: 6 },
    { label: "COMPOSITION", span: 1 },
    { label: "COST", span: 1 },
    { label: "PLATFORM", span: 1 },
  ],
};
const HEAD_COLS: Record<ColMode, HeadCol[]> = {
  metrics: [
    { icon: "#", label: "RANK", cls: "hc-rank", l: true, pin: "rank" },
    { icon: "◉", label: "OPERATOR", cls: "hc-op", l: true, pin: "op", tip: "Operator identity and class" },
    { icon: "↗", label: "TREND", cls: "hc-trend", l: true, tip: "Observed Yield history" },
    { icon: "∑", label: "TOTAL", cls: "hc-tot", k: "Total", tip: "I + O + W + R" },
    { icon: "∑", label: "∑/DAY", cls: "hc-day", k: "∑/Day", tip: "Exact-calendar processed tokens per day" },
    { icon: "Ⅴ", label: "SCALE V", cls: "hc-scale", k: "Scale V", tip: "log10(Input + Output + Cache-write + Cache-read). Each +1 = 10× recorded token activity. Activity volume, not efficiency or unique content. See Metrics.", href: "/metrics#scale-v" },
    { icon: "Υ", label: "YIELD", cls: "hc-yield", k: "Yield" },
    { icon: "▲", label: "SNR", cls: "hc-snr", k: "SNR" },
    { icon: "⚡", label: "VELOCITY", cls: "hc-vel", k: "Velocity" },
    { icon: "⚙", label: "LEVERAGE", cls: "hc-lev", k: "Leverage" },
    { icon: "✧", label: "10×DEV", cls: "hc-dev", k: "10xDEV" },
    { icon: "⋮", label: "OP RATIO", cls: "hc-opratio", k: "Op Ratio", tip: "Full three-term operating ratio" },
    { icon: "◌", label: "EFF", cls: "hc-eff", k: "Efficiency" },
    { icon: "$", label: "$/1M", cls: "hc-cost", k: "$/1M" },
    { icon: "◷", label: "LAST", cls: "hc-last" },
  ],
  raw: [
    { icon: "#", label: "RANK", cls: "hc-rank", l: true, pin: "rank" },
    { icon: "◉", label: "OPERATOR", cls: "hc-op", l: true, pin: "op" },
    { icon: "↗", label: "TREND", cls: "hc-trend", l: true, tip: "Observed Yield history" },
    { icon: "→", label: "INPUT", cls: "hc-i", k: "Input" },
    { icon: "←", label: "OUTPUT", cls: "hc-o", k: "Output" },
    { icon: "✎", label: "CACHE-WRITE", cls: "hc-cw", k: "Cache-write" },
    { icon: "↺", label: "CACHE-READ", cls: "hc-cr", k: "Cache-read" },
    { icon: "∑", label: "TOTAL", cls: "hc-tot", k: "Total" },
    { icon: "∑", label: "∑/DAY", cls: "hc-day", k: "∑/Day" },
    { icon: "⋮", label: "OP RATIO", cls: "hc-opratio", k: "Op Ratio" },
    { icon: "$", label: "TOTAL COST", cls: "hc-cost", k: "Total Cost", tip: "Total observed tokens × cost per million / 1,000,000" },
    { icon: "⬡", label: "PLATFORM", cls: "hc-platform", tip: "Actual submitted platforms, not rollup 'multi'" },
  ],
};

export interface BoardHeadProps {
  mode: ColMode;
  /** Optional sort wiring — the workspace passes the active SORT_KEY name
   *  (e.g. "Yield"), the direction, and a click handler. When `onSort` is
   *  absent the head renders static (reference-v1 behavior); when present,
   *  sortable header cells render as buttons and the active column shows
   *  the ▼/▲ caret. */
  sortKey?: string | null;
  sortDir?: "asc" | "desc" | null;
  onSort?: (key: string) => void;
}

export function BoardHead({ mode, sortKey, sortDir, onSort }: BoardHeadProps) {
  const groups = HEAD_GROUPS[mode];
  const cols = HEAD_COLS[mode];
  return (
    <>
      <tr className="grph">
        {groups.map((g, gi) => (
          <th
            key={g.label}
            colSpan={g.span}
            className={`${gi === 0 ? "l" : "gd"}${g.ac ? " grp-y" : ""}`}
          >
            {g.label}
          </th>
        ))}
      </tr>
      <tr>
        {cols.map((c) => {
          const active = c.k != null && c.k === sortKey;
          const inner = (
            <>
              <span className="hi" aria-hidden>
                {c.icon}
              </span>
              {c.label}
              {active ? (sortDir === "asc" ? " ▲" : " ▼") : ""}
            </>
          );
          return (
            <th
              key={c.label}
              className={`${c.cls}${c.l ? " l" : ""}${c.pin ? " pin pin-" + c.pin : ""}${active ? " sorted" : ""}`}
              title={c.tip}
              aria-sort={
                active
                  ? sortDir === "asc"
                    ? "ascending"
                    : "descending"
                  : undefined
              }
            >
              {onSort && c.k ? (
                <button type="button" className="hsort" onClick={() => onSort(c.k!)}>{inner}</button>
              ) : inner}
              {c.href && <a href={c.href} className="head-help" title="Scale V definition" aria-label="Scale V definition">ⓘ</a>}
            </th>
          );
        })}
      </tr>
    </>
  );
}

/* ---------- row (board.js rows(), verbatim cell order) ---------- */
export interface BoardRowProps {
  o: LiveOperator;
  /** index into the full supplied operators array (the field rank base). */
  i: number;
  /** display rank — i+1 in ops view, position+1 in outliers view. */
  r: number;
  viewMode: ViewMode;
  colMode: ColMode;
  tt: TopSets;
  /** ∑ raw-volume rank for this operator index. */
  rawRank: number;
  /** Secondary performance rank when the Raw mode is active. */
  metricRank?: number;
  /** Position in the current filtered top-three metric maps. */
  metricIndex?: number;
  selected: boolean;
  onSelect: (i: number) => void;
  /** owner 2026-10-08 — quickview affordance: opens the aux peek rail for
      this operator without changing the selection (also Alt+click). */
  onPeek?: (i: number) => void;
}

export const BoardRow = memo(function BoardRow({
  o,
  i,
  r,
  viewMode,
  colMode,
  tt,
  rawRank,
  metricRank,
  metricIndex,
  selected,
  onSelect,
  onPeek,
}: BoardRowProps) {
  const cls = r === 1 ? "top1" : r === 2 ? "top2" : r === 3 ? "top3" : "";
  const viewLabel = viewMode === "ops" ? "Υ PERFORMANCE" : "10×DEV OUTLIER";
  const mark = viewMode === "ops" ? "▲" : "◆";
  const nc = o.nc;
  const mi = metricIndex ?? i;
  const day = o.ptpd ? (o.ptpd.endsWith("/d") ? o.ptpd.slice(0, -2) : o.ptpd) : "—";
  const totalCost = o.cost === "—" ? "—" : (o.num.cost * o.num.total / 1_000_000).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
  return (
    <tr
      className={`${cls}${selected ? " sel-op" : ""}`.trim() || undefined}
      data-op={i}
      onClick={(e) => {
        if (e.altKey && onPeek) onPeek(i);
        else onSelect(i);
      }}
      /* keyboard parity with the reference's click-to-swap — the row keeps
         its <tr> semantics (no role swap) and gains focus + Enter/Space;
         aria-current marks the row feeding the operator dock. */
      tabIndex={0}
      aria-current={selected || undefined}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(i);
        }
      }}
    >
      <td className="pin pin-rank">
        <div className="ranks">
          <span className="r-main">
            {r <= 3 ? mark : ""}
            {r}
          </span>
          <span className="r-sub">{colMode === "metrics" ? "RAW #" + rawRank : "MET #" + (metricRank ?? "—")}</span>
          <div className="rtip">
            <b>{viewLabel} RANK</b> #{r}
            <br />
            <b>ALTERNATE RANK</b> {colMode === "metrics" ? "RAW #" + rawRank : "MET #" + (metricRank ?? "—")}
          </div>
        </div>
      </td>
      <td className="l pin pin-op">
        <div className="op">
          <span className="av" style={avatarStyle(i)}>
            {o.avatarUrl ? (
              /* eslint-disable-next-line @next/next/no-img-element --
                 operator avatar URL; 24px fixed tile, no loader needed */
              <img src={o.avatarUrl} alt={avatarAlt(o.name)} loading="lazy" />
            ) : (
              o.name[0]
            )}
            {/* verified badge — top-left corner of the avatar (owner:
                block badges go in the corner + next to names) */}
            {isVerifiedOp(o.verif) ? (
              <span className="avbd">
                <PixelBadge name="verified" />
              </span>
            ) : null}
          </span>
          <span>
            <span className="nm" title={o.location ? `${o.name} · ◍ ${o.location}` : o.name}>
              {/* Real anchor so crawlers and "open in new tab" reach the
                  profile from the server HTML. A plain click still selects the
                  row (and Alt+click still peeks): the default navigation is
                  cancelled and the event bubbles to the <tr>. Cmd/Ctrl/Shift
                  and middle click open the profile as a normal link. rel comes
                  from the shared profile policy (lib/seo/indexing-policy.ts).
                  tabIndex -1 keeps the row the only tab stop, as before. */}
              <a
                className="nmtxt"
                href={`/user/${encodeURIComponent(o.codename)}`}
                rel={profileLinkRel(o.indexable)}
                tabIndex={-1}
                draggable={false}
                onClick={(e) => {
                  if (!(e.metaKey || e.ctrlKey || e.shiftKey)) e.preventDefault();
                }}
              >
                {o.name}
              </a>
              <IntegrityMark window={o.integrityWindow} flags={o.integrityFlags} />
              <WorkflowMark mode={o.wf === "hitl" || o.wf === "agentic" || o.wf === "hybrid" ? o.wf : null} size="icon" />
              {isVerifiedOp(o.verif) ? (
                <>
                  {" "}
                  <span className="vchk">✓</span>
                </>
              ) : null}
              {(() => {
                const b = o.pixelBadge && Object.hasOwn(BADGE_LABELS, o.pixelBadge)
                  ? o.pixelBadge as PixelBadgeName
                  : badgeForPct(o.pct);
                return b ? (
                  <>
                    {" "}
                    <PixelBadge name={b} />
                  </>
                ) : null;
              })()}
            </span>
            <br />
            <span className="hd">
              {o.handle.startsWith("@") ? o.handle : o.codename}
              {" · "}<span className="tag">{o.klass}</span>
            </span>
            {/* `◍ location` lives in the name tooltip (2026-10-16): the
                third line made rows ~79px tall; two lines keep ~14 rows
                in view. */}
          </span>
          {onPeek && (
            <button
              type="button"
              className="peekbtn"
              title={`quickview ${o.name} (Alt+click)`}
              aria-label={`quickview ${o.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onPeek(i);
              }}
            >
              ◉
            </button>
          )}
        </div>
      </td>
      <td className="l">
        <span className="op-trend" title="Observed Yield history">
          <Sparkline arr={o.trend ?? []} />
        </span>
      </td>
      {colMode === "metrics" ? (
        <>
          <td className={tc(tt.tot, mi) || undefined}>{o.total}</td>
          <td className={tc(tt.day, mi) || undefined} title={throughputTip(o)}>{day}</td>
          <td className="hc-scale">{!nc && Number.isFinite(o.scalev) && o.scalev >= 0 ? o.scalev.toFixed(2) : "—"}</td>
          <td className={"yv" + tc(tt.yield, mi)}>{nc ? "—" : (o.tableYield ?? o.yield)}</td>
          <td className={tc(tt.snr, mi) || undefined}>{o.snr.toFixed(3)}</td>
          <td className={tc(tt.vel, mi) || undefined}>{o.vel.toFixed(2)}</td>
          <td className={tc(tt.lev, mi) || undefined}>{nc ? "—" : o.lev}</td>
          <td className={tc(tt.dev, mi) || undefined}>{nc ? "—" : o.dev.toFixed(2)}</td>
          <td className={tc(tt.ratio, mi) || undefined}>{o.opratioFull ?? o.opratio ?? "—"}</td>
          <td className={tc(tt.eff, mi) || undefined}>{o.tableEff ?? o.eff}</td>
          <td className={tc(tt.cost, mi) || undefined}>{o.cost}</td>
        </>
      ) : (
        <>
          <td className={tc(tt.i, mi) || undefined}>{o.raw.i}</td>
          <td className={tc(tt.o, mi) || undefined}>{o.raw.o}</td>
          <td className={tc(tt.cw, mi) || undefined}>{o.raw.cw}</td>
          <td className={tc(tt.cr, mi) || undefined}>{o.raw.cr}</td>
          <td className={tc(tt.tot, mi) || undefined}>{o.total}</td>
          <td className={tc(tt.day, mi) || undefined}>{day}</td>
          <td className={tc(tt.ratio, mi) || undefined}>{o.opratioFull ?? o.opratio ?? "—"}</td>
          <td className={tc(tt.totalCost, mi) || undefined}>{totalCost}</td>
        </>
      )}
      {colMode === "raw" && (
          <td title={(o.platforms ?? []).join(", ")}>
            {(o.platforms?.length ? o.platforms.join(" · ") : o.platform)}
            <span className="wftag">{o.wf ?? "hitl"}{o.wfProvisional ? "*" : ""}</span>
          </td>
      )}
      {colMode === "metrics" && <td>{o.last}</td>}
    </tr>
  );
});
