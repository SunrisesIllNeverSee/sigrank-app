"use client";

import { UnifiedShare } from "@/components/share/UnifiedShare";
import { avatarAlt } from "@/lib/ui/avatar-alt";
import { WorkspaceAccountOptions } from "./WorkspaceAccountOptions";

import { GroupedRailNav } from "./GroupedRailNav";
import { GlobalSearch } from "./GlobalSearch";
import { BoardBriefings } from "./BoardBriefings";
import { medalLeaders, type MedalStanding } from "./medal-leaders";

/**
 * components/live/LiveBoardWorkspace.tsx — React port of the frozen
 * SignalAF live-board reference workspace (live-board-prototype, tag
 * reference-v1): X-rail nav, header, filter bar, optional banner, featured
 * operator dock, leaderboard table, inspector rail, collapsible footer.
 *
 * Port contract (PHASE2B_IMPLEMENTATION_PLAN.md, WS-1):
 *   - markup + class names verbatim; theme system intact via
 *     proto-scoped.css (.lbw-root[data-theme]) — the site's own
 *     documentElement data-theme is left alone
 *   - logic verbatim: numvOf compact parsing, RMAX from initial.fieldMax
 *     (server full-scope maxima — never recomputed from rendered rows),
 *     opRadar, derived movers, tt1..tt3 top-3 heat, workflow pills
 *     (HITL/HYBRID/AGENTIC — the reference's ops/outlier pair, repurposed
 *     per owner; outlier view survives as SORT=10xDEV)
 *   - sort/filter/search are client-side over the supplied array; the table
 *     renders the current page only — PAGE_SIZE = 10 rows, matching the
 *     reference's `ceil(population / 10)` page chrome. The page count derives
 *     from the LOADED rows (never the population denominator — the mount
 *     hydrates the rest of the field lazily); a page click on an incomplete
 *     field re-fires fetchMore, so the pagination chrome doubles as the
 *     retry path when hydration soft-fails (429). (The prototype shipped the
 *     controls as chrome; the port wires the field-side ones: SORT/CLASS/
 *     PLATFORM/SEARCH (table filter; site-wide search is the title-bar GlobalSearch, owner 2026-10-21); WINDOW is route-owned → onWindowChange)
 *   - fetchMore(page) / fetchDetail(codename, hint) are optional async hooks
 *     for the WS-3/WS-4 wiring — the component is fully standalone on
 *     `initial`. fetchDetail defaults to createDetailFetcher(meta.window):
 *     one session-cached fan-out per codename (profile + history + records,
 *     +snapshot-history for claimed/public ops only — the route 404s
 *     otherwise). The resolved detail merges onto the row via mergeDetail,
 *     so verif/supporter/trend/recs reach the rail tile, the row sparkline
 *     and every dock tab; per-channel failures surface as notes inside the
 *     dock while base field data keeps rendering (the 1,649-call
 *     bulk-history prototype pattern is banned — nothing prefetches).
 *   - theme persistence (2C): ?theme= > lbw-theme localStorage > "green",
 *     applied pre-paint by the LBW_THEME_INIT inline script; the reference
 *     had no persistence (query param only). The site's own
 *     documentElement data-theme stays untouched — scoped via
 *     .lbw-root[data-theme].
 *   - account chrome (2C): /api/auth/session via useBoardSession, the same
 *     client-side pattern as AccountMenu/ProfileAuthGate — signed out →
 *     SIGN IN → /login; signed-in-unlinked → CLAIM SIGNAL → /me; linked →
 *     MY SIGNAL / SETTINGS / API KEYS / SIGN OUT (real signOut +
 *     router.refresh). The `account` prop is a demo/QA override that skips
 *     the session fetch entirely.
 *   - COMPARE seeds /compare?a=<codename> from the selected operator (the
 *     reference's in-board compare.html surface is not ported — the
 *     canonical compare page carries that role).
 *
 * Nav note: the task spec fixes the X-rail nav to Leaderboard / Compare /
 * Hall / Field (reference-v1's inert PROFILE/WRAPPED buttons and the
 * share.html link are dropped — Share lives on the dock's SHARE tab).
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  FieldStat,
  LiveBoardInitialState,
  LiveOperator,
} from "@/lib/board/live-types";
import type { URMember } from "@/lib/board/unranked-status";
import { urMemberProfileRel } from "@/lib/seo/indexing-policy";
import { lbwFontVars } from "./fonts";
import { mountRankedBoardCaptureSurface } from "@/lib/board/board-capture-surface";
import "./proto-scoped.css";
import { BoardHead, BoardRow, type ColMode, type ViewMode } from "./rows";
import { MobileChrome } from "../mobile/MobileChrome";
import { BoardCards } from "../board-mobile/BoardCards";
import { BoardFilterSheet, BoardMobileBar } from "../board-mobile/BoardMobileBar";
import { YouRow } from "./RankMe";
import { usePhone } from "../board-mobile/usePhone";
import {
  OperatorDock,
  OperatorProfileTile,
  SharePreview,
} from "./OperatorDock";
import { useRailIconSet } from "./useRailIconSet";
import { PixelBadge } from "./PixelBadge";
import { SignalMedal } from "./SignalHardware";
import { EarnedMarksModule } from "./EarnedMarksModule";
import { DualSignatureRadar } from "./DualSignatureRadar";
import type { SixAxisFacts, RawAxisFacts } from "./DualSignatureRadar";
import { LineCarousel } from "./FiveStats";
import { ColumnRanks } from "./ColumnRanks";
import { PanelReopenTab, usePanelFocus } from "./PanelReopenTab";
import { PeekPanel } from "./PeekPanel";
import type { FiveStatRow } from "./FiveStats";
import { CombinedSignal } from "./CombinedSignal";
import type { SignalMetricKey, SignalSeries } from "./CombinedSignal";
import { RotatingMovers } from "./MoversRail";
import { RailDialog } from "../profile-v2/RailDialog";
import { ProfileActions } from "./ProfileActions";

import {
  CONTROLS,
  COPY,
  LBW_THEME_INIT,
  PAGE_SIZE,
  SORT_ASC,
  SORT_KEY,
  THEMES,
  WINDOW_SLUG,
  computeTT,
  numLev,
  numTotal,
  numYield,
  numvOf,
  opRadar,
  persistLbwTheme,
  profileFor,
  rawRankMap,
  resolveLbwTheme,
  rmaxOf,
  windowLabel,
  type ProfileView,
  type ThemeName,
  avatarStyle,
} from "./utils";
import { track } from "@/lib/infra/posthog/events";
import { liveTrack } from "./analytics";
import {
  createDetailFetcher,
  detailFailed,
  mergeDetail,
  type DetailStatus,
  type FetchDetail,
  type LiveOperatorDetail,
} from "./enrich";
import { useBoardSession } from "./session";
import { archiveCountLabel } from "@/lib/stats/operator-counts";

export interface LiveBoardWorkspaceProps {
  /** SSR payload — see lib/board/live-types.ts. */
  initial: LiveBoardInitialState;
  /** WS-3: fetch page N of the field; returned rows append to the board. */
  fetchMore?: (
    page: number,
  ) => Promise<LiveOperator[] | void> | LiveOperator[] | void;
  /** WS-4: fetch detail for the selected operator's drill tabs. Defaults to
   *  createDetailFetcher(meta.window) — the session-cached same-origin fan
   *  out in enrich.ts. Pass an explicit no-op/stub to stay fixture-pure. */
  fetchDetail?: FetchDetail;
  /** WINDOW select override — default navigates to /board/<slug>. */
  onWindowChange?: (windowSlug: string) => void;
  /** Account chrome override (demo/QA). Omit → the real /api/auth/session
   *  surface resolves (useBoardSession). */
  account?: { name: string; rank: string };
  /** Mount-side field-hydration state — drives the pagination chrome's
   *  SYNCING / SYNC-FAILED indicators. Omit in standalone/demo usage (a
   *  complete field reads as "ready"). */
  fieldStatus?: LiveFieldStatus;
  /** Server-rendered content appended to the foot of the board stage, below
   *  the table (the page's collapsed FAQ). Omit → board-only stage. */
  stageFooter?: ReactNode;
  /** Newest blog/article post for Wire / Notes (server-resolved, no extra request). */
  newestPost?: { slug: string; title: string } | null;
  /** Page H1 override ({a}<em>{b}</em>) so the homepage and /board/all differ. */
  heading?: { a: string; b: string };
  /** Homepage only: show the archive disclosure to signed-out visitors. */
  isHome?: boolean;
}

/** Field-hydration lifecycle reported by the mount (live-board-mount.tsx). */
export type LiveFieldStatus = "idle" | "loading" | "ready" | "error";

/* rail module ids — reference module order: field, hall, compare, movers,
   share; "profile" is inserted first while the operator is docked. */
type RailId =
  | "profile"
  | "field"
  | "hall"
  | "honors"
  | "compare"
  | "movers"
  | "share";
/* Right-rail module order (owner 2026-10-06): interactive share, movement,
   compare, then rotating field stats, hall spotlight —
   the profile module moved to the left sidebar ("banner + op profile"),
   which is why "profile" is absent. */
/* Owner 2026-10-06 (second pass): profile module ↔ top movers swapped —
   movers sit in the left sidebar under the banner; the operator profile
   lives in the inspector rail at movers' old slot. */
/* Third pass (2026-10-06): global stats leave both sidebars entirely
   (owner defers them) — "field"/HOT STATS and the compare module exit
   the inspector; compare moved to the left sidebar. Inspector = share,
   profile, hall. */
/* Owner 2026-10-21: RECENTS & SOON removed (its coming-soon caption already
   lives in the left rail) — inspector = share, profile, awards & badges. */
const BASE_RAIL_ORDER: RailId[] = ["share", "profile", "honors"];
const RAIL_TITLE: Record<RailId, string> = {
  profile: "OPERATOR PROFILE",
  field: "HOT STATS",
  hall: "HALL OF SIGNAL",
  honors: "AWARDS & BADGES",
  compare: "COMPARE OPERATORS",
  movers: "TOP MOVERS",
  share: "SHARE YOUR SIGNAL",
};

/* ---------- HOT STATS (owner 2026-10-06): the rail's field module rotates
   one board stat at a time instead of duplicating the banner's static
   strip. Same fieldStats source, one cell rotating on a timer. ---------- */
/* Rotating medal deck for HALL OF SIGNAL — one box cycling gold /
   silver / bronze brackets (owner: "one box 3 slides"). */
/* Podium grid for HALL OF SIGNAL — owner: one box, three columns, top-3
   gold / silver / bronze all visible at once (like compare's slots). */
/* Paged medal deck for HALL OF SIGNAL — owner: "three pages, 3 per page,
   one for each medal type" — auto-rotates with page dots. */
function MedalDeck({
  medals,
  ops,
  onSelect,
}: {
  medals: { name: string; list: MedalStanding[] }[];
  ops: LiveOperator[];
  onSelect?: (i: number) => void;
}) {
  const [s, setS] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setS((i) => (i + 1) % 3), 4000);
    return () => clearInterval(t);
  }, []);
  const slide = medals[s % medals.length];
  return (
    <div className="hbox">
      <div className="awbox-h">
        {slide.name.toUpperCase()} MEDALS
        <span className="mut"> · top 3</span>
      </div>
      {/* owner: "three profiles horizontal, similar to compare" —
          compare-slot-style cards in a row per page. */}
      <div className="podrow">
        {slide.list.slice(0, 3).map(({ operator: o, count }) => {
          const k = ops.indexOf(o);
          /* LB-G01 approved direction: SignalMedal hardware up top, the
             holder's profile icon centered in the card, name + standing
             below — three horizontal slots per metal slide. */
          const medalRank = (
            slide.name === "gold" ? 1 : slide.name === "silver" ? 2 : 3
          ) as 1 | 2 | 3;
          return (
            <button
              key={o.codename}
              type="button"
              className="podcard"
              title={o.name}
              onClick={() => onSelect?.(k)}
            >
              <SignalMedal rank={medalRank} size={26} />
              <span className="mav">
                {o.avatarUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img src={o.avatarUrl} alt={avatarAlt(o.name)} loading="lazy" />
                ) : (
                  o.name[0]
                )}
              </span>
              <span className="tm">{o.name}</span>
              <span className="tv mono">{count} {count === 1 ? "medal" : "medals"}</span>
            </button>
          );
        })}
        {Array.from({ length: 3 - Math.min(3, slide.list.length) }).map(
          (_, i) => (
            <div className="podcard empty" key={i}>
              {/* vacant slots keep the same footprint — muted hardware +
                  explicit VACANT label, never a bare dash */}
              <SignalMedal
                rank={(slide.name === "gold" ? 1 : slide.name === "silver" ? 2 : 3) as 1 | 2 | 3}
                size={24}
                muted
              />
              <span className="vacancy">VACANT</span>
            </div>
          ),
        )}
      </div>
      {!slide.list.length && (
        <p className="drill-note">— NO {slide.name.toUpperCase()} HOLDERS</p>
      )}
      <div className="pg-dots">
        {medals.map((m, i) => (
          <button
            key={m.name}
            type="button"
            className={`pg-dot${i === s % 3 ? " on" : ""}`}
            aria-label={`show ${m.name} medals`}
            onClick={() => setS(i)}
          />
        ))}
      </div>
      <p className="drill-note">Current window · metric standings</p>
    </div>
  );
}

/* LB-G06 — six-axis fact vector for the dual signature radar (SNR,
   Velocity, Leverage, 10xDEV, Scale V, Efficiency — the six derived
   headline metrics, no raw token pillars). eff arrives as a compact
   display string — a missing/"—" cell is an absent measurement, never
   an observed zero (numvOf("—") → 0). */
const effFactOf = (o: LiveOperator): number | null =>
  o.num?.eff ?? (o.eff && o.eff !== "—" ? numvOf(o.eff) : null);

export const rawFactsOf = (o: LiveOperator): RawAxisFacts => ({
  input: o.num?.i ?? (o.raw.i !== "—" ? numvOf(o.raw.i) : null),
  output: o.num?.o ?? (o.raw.o !== "—" ? numvOf(o.raw.o) : null),
  cacheRead: o.num?.cr ?? (o.raw.cr !== "—" ? numvOf(o.raw.cr) : null),
  cacheWrite: o.num?.cw ?? (o.raw.cw !== "—" ? numvOf(o.raw.cw) : null),
  total: numTotal(o),
  cost: o.num?.cost ?? (o.cost !== "—" ? numvOf(o.cost) : null),
});

export const sixFactsOf = (o: LiveOperator): SixAxisFacts => ({
  snr: o.snr,
  velocity: o.vel,
  leverage: numLev(o),
  dev10x: o.dev,
  scaleV: o.scalev,
  efficiency: effFactOf(o),
});

/* Real same-axis field reference: per-axis statistical median across the
   eligible cohort. Below 3 operators a median isn't meaningful → null.
   Exclusions: non-compounding rows (their canonical metrics render "—",
   not measurements), absent/non-finite values, and display-string "—"
   (numvOf("—") → 0 must never count as an observed zero). */
export const fieldSixMedian = (ops: LiveOperator[]): SixAxisFacts | null => {
  const eligible = ops.filter((o) => !o.nc);
  if (eligible.length < 3) return null;
  const med = (xs: (number | null | undefined)[]) => {
    const s = xs.filter((v): v is number => Number.isFinite(v)).sort(
      (a, b) => a - b,
    );
    if (!s.length) return null;
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };
  return {
    snr: med(eligible.map((o) => o.snr)),
    velocity: med(eligible.map((o) => o.vel)),
    leverage: med(eligible.map((o) => numLev(o))),
    dev10x: med(eligible.map((o) => o.dev)),
    scaleV: med(eligible.map((o) => o.scalev)),
    efficiency: med(eligible.map(effFactOf)),
  };
};

/* LB-G08 — five-stat rows from real dated history/snapshot points.
   tsOf returns the real parsed UTC ms — invalid dates yield NaN and are
   excluded downstream (ordered()/MetricGraph both drop non-finite
   timestamps). An index is never a calendar point. */
const tsOf = (s: string) => Date.parse(s);

/* The history feed emits many rows per calendar day (each accepted
   submission), all stamped at day precision. Plotting raw rows stacks
   every same-day record at one x — vertical strokes, not shapes.
   dailyClose keeps the LAST record of each distinct day: the day's
   closing state, standard close-series semantics. Observed values only
   — no aggregation invents anything; intra-day order comes from the
   feed's own row order. Snapshots carry second-precision submittedAt so
   they keep every point. */
const dailyClose = <T,>(rows: T[], day: (r: T) => string): T[] => {
  const last = new Map<string, number>();
  rows.forEach((r, i) => last.set(day(r), i));
  return [...last.values()].map((i) => rows[i]);
};

const fiveStatRows = (
  selOp: LiveOperator | null | undefined,
  profile: ProfileView | null,
  hist: { date: string; score: number; rank: number; yieldv: number }[],
  snaps: { submittedAt: string; leverage: number | null; velocity: number | null }[],
): FiveStatRow[] => {
  const histDay = dailyClose(hist, (h) => h.date);
  return [
  {
    name: "YIELD",
    display: selOp ? numYield(selOp).toLocaleString() : "—",
    /* yieldv 0 = a non-compounding day — preserve as a real gap, never
       flatten missingness into fake zeroes. */
    history: histDay.map((h) => ({
      timestamp: tsOf(h.date),
      value: h.yieldv > 0 ? h.yieldv : null,
    })),
  },
  {
    name: "SCORE",
    display: histDay.length ? histDay[histDay.length - 1].score.toFixed(1) : "—",
    history: histDay.map((h) => ({
      timestamp: tsOf(h.date),
      value: h.score > 0 ? h.score : null,
    })),
  },
  {
    name: "RANK",
    display: profile ? `#${profile.rank}` : "—",
    history: histDay.map((h) => ({
      timestamp: tsOf(h.date),
      value: h.rank > 0 ? h.rank : null,
    })),
  },
  {
    name: "LEVERAGE",
    display: selOp ? numLev(selOp).toLocaleString() : "—",
    history: snaps.map((s) => ({
      timestamp: tsOf(s.submittedAt),
      value: s.leverage,
    })),
  },
  {
    name: "VELOCITY",
    display: selOp ? selOp.vel.toFixed(2) : "—",
    history: snaps.map((s) => ({
      timestamp: tsOf(s.submittedAt),
      value: s.velocity,
    })),
  },
  ];
};

/* LB-G15 — the operator profile's two internal slides share one fixed
   viewport: VISUAL (dual signature radar) / STAT HIGHLIGHTS (the five
   original graph encodings). Ported from OperatorProfileTwoSlides. */
export function ProfileSlides({
  visual,
  stats,
}: {
  visual: React.ReactNode;
  stats: React.ReactNode;
}) {
  const [slide, setSlide] = useState<"visual" | "stats">("visual");
  return (
    <div className="profslides">
      <div className="profslides-vp">{slide === "visual" ? visual : stats}</div>
      <nav className="profslides-nav" aria-label="Operator profile views">
        <button
          type="button"
          aria-pressed={slide === "visual"}
          className={slide === "visual" ? "on" : ""}
          onClick={() => setSlide("visual")}
        >
          VISUAL
        </button>
        <button
          type="button"
          aria-pressed={slide === "stats"}
          className={slide === "stats" ? "on" : ""}
          onClick={() => setSlide("stats")}
        >
          STAT HIGHLIGHTS
        </button>
      </nav>
    </div>
  );
}

interface BoardShotFilters {
  window: string;
  platform: string;
  classFilter: string;
  sort: string;
  colMode: string;
  page: number;
  lastPage: number;
}

function escapeShot(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/* captureBoardTable — pre-redesign output: branded overlay strip
   (SigRank — Leaderboard Snapshot + filter chips + timestamp) composed
   above the table card only. No rails, no sidebars, no page chrome. */
async function captureBoardTable(
  target: HTMLElement,
  f: BoardShotFilters,
) {
  const ts = new Date().toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  });
  const parts: string[] = [`Window: ${f.window}`];
  if (f.platform && f.platform !== CONTROLS.platforms[0]) parts.push(`Platform: ${f.platform}`);
  if (f.classFilter && f.classFilter !== CONTROLS.classes[0]) parts.push(`Class: ${f.classFilter}`);
  if (f.colMode !== "metrics") parts.push(`View: ${f.colMode}`);
  if (f.sort && f.sort !== CONTROLS.sorts[0]) parts.push(`Sort: ${f.sort}`);
  if (f.lastPage > 1) parts.push(`Page ${f.page}/${f.lastPage}`);

  const overlay = document.createElement("div");
  overlay.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 20px;background:rgb(var(--bg-surface));border-bottom:1px solid rgb(var(--bg-border));font-family:Roboto,-apple-system,system-ui,sans-serif;font-size:13px;color:rgb(var(--text-primary));white-space:nowrap;";
  overlay.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;font-weight:700;">
      <span style="color:rgb(var(--gold));font-size:16px;">SigRank</span>
      <span style="color:rgb(var(--text-muted));font-weight:400;">— Leaderboard Snapshot</span>
    </div>
    <div style="display:flex;gap:12px;flex-wrap:wrap;color:rgb(var(--text-muted));font-size:11px;">
      ${parts.map((p) => `<span style="padding:2px 8px;border:1px solid rgb(var(--bg-border));border-radius:4px;">${escapeShot(p)}</span>`).join("")}
    </div>
    <div style="color:rgb(var(--text-muted));font-size:11px;font-variant-numeric:tabular-nums;">${escapeShot(ts)}</div>
  `;

  // Clone the ranked table into a full-size, offscreen export surface.
  // The live scroll container (and React-owned table) remain untouched.
  await document.fonts.ready;
  const { surface, width, height, dispose } =
    mountRankedBoardCaptureSurface(target, overlay);
  try {
    const { toBlob } = await import("html-to-image");
    const blob = await toBlob(surface, {
      width,
      height,
      cacheBust: true,
      imagePlaceholder:
        "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32'%3E%3Crect width='32' height='32' fill='%23151e15'/%3E%3C/svg%3E",
      pixelRatio: 2,
      backgroundColor: "#080e08",
      filter: (node) =>
        !(
          typeof window !== "undefined" &&
          node instanceof HTMLImageElement &&
          node.src &&
          !node.src.startsWith(window.location.origin) &&
          !node.src.startsWith("data:")
        ),
    });
    if (!blob || blob.type !== "image/png")
      throw new Error("PNG export did not produce an image");
    const slug = f.window.replace(/[^a-z0-9]/gi, "-").toLowerCase();
    const link = document.createElement("a");
    link.download = `sigrank-board-${slug}-p${f.page}.png`;
    const downloadUrl = URL.createObjectURL(blob);
    link.href = downloadUrl;
    link.click();
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
  } finally {
    dispose();
  }
}

function BoardShotButton({
  tableRef,
  filters,
}: {
  tableRef: React.RefObject<HTMLElement | null>;
  filters: BoardShotFilters;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const take = useCallback(async () => {
    const target = tableRef.current;
    if (!target) return;
    setBusy(true);
    setError("");
    try {
      await captureBoardTable(target, filters);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Screenshot failed");
    } finally {
      setBusy(false);
    }
  }, [tableRef, filters]);
  return (
    <>
      <button
        type="button"
        className="exp"
        onClick={take}
        disabled={busy}
        title="Download a PNG of the leaderboard table with a filter summary"
      >
        ▤ {busy ? "Capturing…" : "Screenshot PNG"}
      </button>
      {error ? (
        <span className="shoterr" role="alert">
          {error}
        </span>
      ) : null}
    </>
  );
}

function HotStats({ stats }: { stats: FieldStat[] }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (stats.length < 2) return;
    const t = setInterval(() => setI((x) => (x + 1) % stats.length), 4200);
    return () => clearInterval(t);
  }, [stats.length]);
  if (!stats.length) return <p className="drill-note">— NO FIELD STATS</p>;
  const s = stats[i % stats.length];
  return (
    <div className="hotstat">
      <div className="hs-v">{s.value}</div>
      <div className="hs-l">{s.field.replace(/_/g, " ").toUpperCase()}</div>
      <div className="hs-dots" aria-hidden>
        {stats.map((_, k) => (
          <span key={k} className={k === i ? "on" : ""} />
        ))}
      </div>
    </div>
  );
}

export function LiveBoardWorkspace({
  initial,
  fetchMore,
  fetchDetail,
  onWindowChange,
  account,
  fieldStatus,
  stageFooter,
  newestPost,
  heading,
  isHome = false,
}: LiveBoardWorkspaceProps) {
  /* ---------- theme switch (LB-20) — ?theme= > lbw-theme localStorage >
     "green"; state lives on .lbw-root's data-theme (the site's own
     documentElement theme is never touched). LBW_THEME_INIT below rewrites
     the SSR'd attribute pre-paint; clicks persist. ---------- */
  const [theme, setTheme] = useState<ThemeName>(resolveLbwTheme);

  /* Shift+T cycles the WORKSPACE palettes — same gesture as the site-wide
     ThemeCycleShortcut (which still swaps the hidden site theme behind the
     board; harmless — .lbw-root owns its own data-theme). Same guards:
     Shift only, never inside inputs. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "T" && e.key !== "t") return;
      if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        el?.isContentEditable
      )
        return;
      setTheme((t) => {
        const next =
          THEMES[(THEMES.indexOf(t) + 1) % THEMES.length] ?? "green";
        persistLbwTheme(next);
        liveTrack.themeChanged(next);
        return next;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- field data (all client-side over the supplied array) --- */
  const [extraOps, setExtraOps] = useState<LiveOperator[]>([]);
  const [trendsByCode, setTrendsByCode] = useState<Record<string, number[]>>({});
  const [signupSummary, setSignupSummary] = useState<{
    registered_total: number; ranked_total: number; unranked_total: number;
    next_member_position: number; as_of: string;
    ur_total: number; ranked_metrics_population: number;
    members: URMember[];
  } | null>(null);

  // Two bounded calls for the whole board; never N+1 fetches per operator.
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setTrendsByCode({});
    fetch("/api/v1/board/trends?window=" + encodeURIComponent(initial.meta.window), { signal: controller.signal })
      .then((r) => { if (!r.ok) throw new Error("history unavailable"); return r.json(); })
      .then((v) => { if (active && v?.metric === "yield" && v.trends) setTrendsByCode(v.trends); })
      .catch(() => {});
    return () => { active = false; controller.abort(); };
  }, [initial.meta.window]);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetch("/api/v1/board/signup-summary", { signal: controller.signal })
      .then((r) => { if (!r.ok) throw new Error("registration aggregate unavailable"); return r.json(); })
      .then((v) => {
        // Fail closed if a partial or inconsistent account list is returned.
        if (active && Number.isInteger(v?.ranked_total) &&
            Number.isInteger(v?.unranked_total) &&
            Array.isArray(v?.members) &&
            v.members.length === v.unranked_total &&
            v.ur_total === v.unranked_total &&
            v.ranked_metrics_population === v.ranked_total &&
            v.registered_total === v.ranked_total + v.ur_total &&
            v.members.every((m: URMember, i: number) =>
              m.position === v.next_member_position + i &&
              m.rank_status === "UR" && m.performance_eligible === false &&
              m.metrics === null)) setSignupSummary(v);
      }).catch(() => {});
    return () => { active = false; controller.abort(); };
  }, []);

  const baseOps = useMemo(
    () =>
      extraOps.length
        ? [...initial.operators, ...extraOps]
        : initial.operators,
    [initial.operators, extraOps],
  );

  /* ---------- WS-4 drill-down enrichment (lazy, session-cached) ----------
     One detail fan-out per `${window}:${codename}` — the same key the
     enrich.ts session cache uses, so window switches re-resolve. Resolved
     details overlay onto the base row (mergeDetail) so every surface sees
     enriched fields uniformly. */
  const [details, setDetails] = useState<
    Record<string, { status: DetailStatus; detail?: LiveOperatorDetail }>
  >({});
  const defaultFetcher = useMemo(
    () => createDetailFetcher(initial.meta.window),
    [initial.meta.window],
  );
  const detailFetcher: FetchDetail = fetchDetail ?? defaultFetcher;
  const detailKey = useCallback(
    (codename: string) => `${initial.meta.window}:${codename}`,
    [initial.meta.window],
  );

  const ops = useMemo(() => {
    let touched = false;
    const next = baseOps.map((o) => {
      const e = details[detailKey(o.codename)];
      let candidate = o;
      if (e?.status === "ready" && e.detail) {
        touched = true;
        candidate = mergeDetail(o, e.detail);
      }
      // Single source for the row sparkline: the per-window, per-day Yield series.
      const history = trendsByCode[o.codename];
      if (history?.length >= 2) {
        touched = true;
        candidate = { ...candidate, trend: history };
      }
      return candidate;
    });
    return touched ? next : baseOps;
  }, [baseOps, details, detailKey, trendsByCode]);
  const rmax = useMemo(() => rmaxOf(initial.fieldMax), [initial.fieldMax]);
  const medals = useMemo(() => medalLeaders(ops), [ops]);

  /* ---------- board state ---------- */
  const [colMode, setColMode] = useState<ColMode>("metrics");
  /* leftOn = left sidebar (banner + operator profile) visibility — explicit
     title-bar glyph, VS Code panel pattern; never media-query reflow. */
  const [leftOn, setLeftOn] = useState(true);
  const [windowSel, setWindowSel] = useState(() =>
    windowLabel(initial.meta.window),
  );
  const [platformSel, setPlatformSel] = useState<string>(CONTROLS.platforms[0]);
  const [classSel, setClassSel] = useState<string>(CONTROLS.classes[0]);
  /* Workflow pills (owner spec): HITL | HYBRID | AGENTIC — "hybrid" is the
     middle pill and means the COMBINED view (both workflow types + the
     unresolved field — replaces the old "All"), and is the default on
     open. hitl/agentic = only rows carrying that resolved mode. */
  // Owner: only HITL / Hybrid / Autonomous, default Hybrid = combined view.
  // A specifically classified HYBRID operator still requires both evidence axes.
  const [wfSel, setWfSel] = useState<"hybrid" | "hitl" | "agentic">("hybrid");
  const [sortSel, setSortSel] = useState<string>(CONTROLS.sorts[0]);
  /* sortFlip = header-click direction toggle (owner: sortable columns);
     re-clicking the active column flips asc/desc off SORT_ASC's default. */
  const [sortFlip, setSortFlip] = useState(false);
  /* Fix (owner report 2026-10-06): never call setSortFlip inside the
     setSortSel updater — StrictMode double-invokes updaters in dev, so the
     flip fired twice and cancelled itself (columns never reversed). */
  const onSortColumn = useCallback(
    (key: string) => {
      if (key === sortSel) {
        setSortFlip((f) => !f);
      } else {
        setSortSel(key);
        setSortFlip(false);
      }
    },
    [sortSel],
  );
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  /* The reference's ops/outlier pill pair is now the workflow filter (owner:
     HITL replaces Operators, Agentic replaces Outliers, Both = combined).
     The outlier VIEW survives as SORT=10xDEV — derive the row cosmetics
     from it so ◆/position ranks/"10×DEV OUTLIER" still fire on a dev sort. */
  const viewMode: ViewMode = sortSel === "10xDEV" ? "out" : "ops";

  /* ?mode=hitl|agentic|hybrid — the pre-2B board's workflow-view URL contract.
     Read post-mount (the page stays static/ISR-cacheable) and re-read on
     window swaps, whose router.push carries the param forward. */
  useEffect(() => {
    const m = new URLSearchParams(window.location.search).get("mode");
    setWfSel(m === "hitl" || m === "agentic" ? m : "hybrid");
  }, [initial.meta.window]);

  /* WINDOW self-heal (R2): the mount normally remounts the workspace on a
     route swap (key={meta.window}), but a prop-driven window change must
     resync the select without relying on that remount. */
  useEffect(() => {
    setWindowSel(windowLabel(initial.meta.window));
  }, [initial.meta.window]);

  /* Any filter/view/sort/search/window change returns to page 1 — the
     visible set shrinks, so a deep page pointer would strand the table. */
  useEffect(() => {
    setPage(1);
  }, [search, classSel, platformSel, wfSel, viewMode, sortSel, initial.meta.window]);

  /* ---------- selected operator + dock ---------- */
  const [selected, setSelected] = useState<number>(() =>
    initial.featured ? -1 : initial.operators.length ? 0 : -1,
  );
  const [docked, setDocked] = useState(true); // reference: starts docked
  const [userPicked, setUserPicked] = useState(false);
  const profile = useMemo(
    () => profileFor(initial, ops, selected, rmax),
    [initial, ops, selected, rmax],
  );

  /* dual-radar baseline (owner 2026-10-06, compare-page style): when a
     non-featured operator is selected, overlay the FIELD LEADER's radar
     behind the operator's polygon; featured/no-match falls back to the
     dock's FIELD MAX rim. */
  const featuredRow = useMemo(
    () => ops.find((o) => o.codename === initial.featured?.codename) ?? null,
    [ops, initial.featured],
  );
  /* owner 2026-10-06: featured selection fell back to FIELD MAX — a rim
     polygon by definition, so the radar read "maxed out". When another
     operator is selected the baseline is the #1 leader's polygon so the
     leader comparison survives. */
  const radarBaseline = useMemo(() => {
    if (selected === -1 || !featuredRow) return undefined;
    return {
      label: `#1 ${initial.featured?.name ?? featuredRow.name}`,
      vals: opRadar(featuredRow, rmax),
    };
  }, [selected, featuredRow, initial.featured, rmax]);
  /* ---------- selection → enrichment trigger ----------
     A selection (row, featured card, hall hex, mover row) resolves to a
     codename — featured without a field match falls back to the featured
     payload's own codename so the drill still syncs against the API. */
  const selOp = profile?.op ?? null;
  const selCodename =
    selected === -1
      ? (selOp?.codename ?? initial.featured?.codename ?? null)
      : (selOp?.codename ?? null);
  const selEntry = selCodename ? details[detailKey(selCodename)] : undefined;
  const selDetail = selEntry?.detail ?? null;
  const selDetailStatus: DetailStatus = selEntry?.status ?? "idle";

  /* Selection funnel (2D analytics) — fires only on user-initiated picks
     (board row, mover row, hall hex); the featured-operator mount selection
     does NOT count. */
  const handleSelect = useCallback(
    (i: number) => {
      setSelected(i);
      setUserPicked(true);
      const codename =
        i === -1 ? initial.featured?.codename : ops[i]?.codename;
      if (!codename) return;
      liveTrack.operatorSelected({
        codename,
        rank: i >= 0 ? i + 1 : (initial.featured?.rank ?? null),
      });
    },
    [ops, initial.featured],
  );

  /* board_viewed — parity with LeaderboardTable's instrumentation: fires on
     mount and on window/view swaps (the window prop also remounts via key,
     so this covers route navigation either way). */
  useEffect(() => {
    track.boardViewed(initial.meta.window, {
      view: viewMode,
      total: initial.population.count,
    });
  }, [initial.meta.window, initial.population.count, viewMode]);

  useEffect(() => {
    if (!selCodename) return;
    const key = detailKey(selCodename);
    let alive = true;
    /* functional-set guard: never regress a ready/loading entry — re-select
       of a cached codename replays the resolved promise silently. */
    setDetails((prev) =>
      prev[key] ? prev : { ...prev, [key]: { status: "loading" } },
    );
    Promise.resolve(detailFetcher(selCodename, { claimed: selOp?.claimed }))
      .then((det) => {
        if (!alive) return;
        const d = det || undefined;
        setDetails((prev) => ({
          ...prev,
          [key]:
            d && !detailFailed(d)
              ? { status: "ready", detail: d }
              : d
                ? { status: "error", detail: d }
                : { status: "error" },
        }));
      })
      .catch(() => {
        if (alive) {
          setDetails((prev) => ({
            ...prev,
            [key]: { status: "error" },
          }));
        }
      });
    return () => {
      alive = false;
    };
    /* `details` is deliberately NOT a dep: reads happen inside functional
       updates, and enrich.ts's session cache makes a replayed fetch free —
       re-running on every details write would churn renders; skipping it
       also keeps StrictMode's double-mount from stranding a `loading`
       entry whose in-flight promise belongs to the discarded first run. */
  }, [selCodename, selOp?.claimed, detailKey, detailFetcher]);

  /* ---------- quickview (owner 2026-10-08): peek another operator into an
     aux rail without disturbing the selection. Triggered from a row's peek
     glyph or Alt+click — explicit intent only (nothing prefetches: the
     fetch runs through the same session-cached detail fan-out). */
  const [peekCodename, setPeekCodename] = useState<string | null>(null);
  const peekIdx = peekCodename
    ? ops.findIndex((o) => o.codename === peekCodename)
    : -1;
  const peekOp = peekIdx >= 0 ? ops[peekIdx] : null;
  const peekEntry = peekCodename
    ? details[detailKey(peekCodename)]
    : undefined;
  const peekDetail = peekEntry?.detail ?? null;
  const peekDetailStatus: DetailStatus = peekEntry?.status ?? "idle";
  const peekProfile = useMemo(
    () => (peekIdx >= 0 ? profileFor(initial, ops, peekIdx, rmax) : null),
    [initial, ops, peekIdx, rmax],
  );
  const peekStatRows = useMemo(
    () =>
      fiveStatRows(
        peekOp,
        peekProfile,
        peekDetail?.history ?? [],
        peekDetail?.snapshots ?? [],
      ),
    [peekOp, peekProfile, peekDetail],
  );
  const handlePeek = useCallback(
    (i: number) => setPeekCodename(ops[i]?.codename ?? null),
    [ops],
  );

  /* peek detail fan-out — same cache/dedupe contract as the selection
     loader above. */
  useEffect(() => {
    if (!peekCodename) return;
    const key = detailKey(peekCodename);
    let alive = true;
    setDetails((prev) =>
      prev[key] ? prev : { ...prev, [key]: { status: "loading" } },
    );
    Promise.resolve(
      detailFetcher(peekCodename, { claimed: peekOp?.claimed }),
    )
      .then((det) => {
        if (!alive) return;
        const d = det || undefined;
        setDetails((prev) => ({
          ...prev,
          [key]:
            d && !detailFailed(d)
              ? { status: "ready", detail: d }
              : d
                ? { status: "error", detail: d }
                : { status: "error" },
        }));
      })
      .catch(() => {
        if (alive)
          setDetails((prev) => ({ ...prev, [key]: { status: "error" } }));
      });
    return () => {
      alive = false;
    };
  }, [peekCodename, peekOp?.claimed, detailKey, detailFetcher]);

  /* Esc dismisses the peek rail. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPeekCodename(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- account chrome (2C) — real session surface; the `account`
     prop is a demo/QA override that skips the fetch entirely. ---------- */
  const session = useBoardSession(!account);
  const ownIndex = session.codename
    ? ops.findIndex((o) => o.codename === session.codename)
    : -1;
  /* Signed-in, linked operators take precedence over the featured example.
     Unknown/currently unranked operators get no impersonated fallback. */
  useEffect(() => {
    if (account || !session.loaded || !session.signedIn || userPicked) return;
    setSelected(ownIndex >= 0 ? ownIndex : -2);
  }, [account, session.loaded, session.signedIn, session.codename, ownIndex, userPicked]);
  const restoreMyProfile = useCallback(() => {
    setUserPicked(false);
    setSelected(ownIndex >= 0 ? ownIndex : -2);
  }, [ownIndex]);

  /* ---------- rail module stack (reorderable + hideable) ---------- */
  const [railOrder, setRailOrder] = useState<RailId[]>(BASE_RAIL_ORDER);
  const [hiddenIds, setHiddenIds] = useState<RailId[]>([]);
  /* ids no longer in RAIL_TITLE (e.g. the retired "soon" module in a stale
     saved order) are dropped rather than rendered. */
  const visibleRail = railOrder.filter(
    (id) => id in RAIL_TITLE && !hiddenIds.includes(id),
  );

  /* ⇄ FEATURE flips the drill card between floating (.feat over the board)
     and docked (compact tile in the LEFT sidebar's OPERATOR PROFILE mod —
     owner 2026-10-06 IA: left = banner + op profile, right = share/movers/
     compare/field context). */
  const toggleDock = useCallback(() => setDocked((v) => !v), []);

  const moveModule = useCallback(
    (id: RailId, dir: -1 | 1) => {
      setRailOrder((o) => {
        const vis = o.filter((x) => !hiddenIds.includes(x));
        const pos = vis.indexOf(id);
        const sib = vis[pos + dir];
        if (pos < 0 || sib === undefined) return o;
        const next = [...o];
        const ai = next.indexOf(id);
        const bi = next.indexOf(sib);
        next[ai] = sib;
        next[bi] = id;
        return next;
      });
    },
    [hiddenIds],
  );

  const hideModule = useCallback(
    (id: RailId) => setHiddenIds((h) => (h.includes(id) ? h : [...h, id])),
    [],
  );
  const restoreModule = useCallback(
    (id: RailId) => setHiddenIds((h) => h.filter((x) => x !== id)),
    [],
  );

  /* ---------- derived rails ---------- */

  /* ---------- filtered/ordered row pairs ([op, fieldIndex]) ---------- */
  const ordered = useMemo(() => {
    let arr = ops.map((o, i) => [o, i] as [LiveOperator, number]);
    const q = search.trim().toLowerCase();
    if (q) {
      arr = arr.filter(
        ([o]) =>
          o.codename.toLowerCase().includes(q) ||
          o.name.toLowerCase().includes(q) ||
          o.handle.toLowerCase().includes(q),
      );
    }
    if (classSel !== "All Classes") {
      arr = arr.filter(
        ([o]) => o.klass === classSel || o.klass.startsWith(`${classSel} `),
      );
    }
    if (wfSel !== "hybrid") {
      arr = arr.filter(([o]) => {
        // PRESENTATION COHORTS (not verification): original HCM rows resolve
        // as HITL. Unresolved rows are legacy outlier candidates for the
        // Autonomous review tab; null mode does NOT mean proven autonomy.
        // Owner requested a later independent threshold audit before rollout.
        if (wfSel === "hitl") return o.wf === "hitl" || o.wf === "hybrid";
        return o.wf === "agentic" || o.wf === "hybrid" || o.wf === null;
      });
    }
    if (platformSel !== "All Platforms") {
      const key = platformSel.toLowerCase().split(" ")[0];
      arr = arr.filter(([o]) => {
        const submitted = (o.platforms ?? []).map((p) => p.toLowerCase());
        return submitted.includes(key) || (!submitted.length && o.platform.toLowerCase() === key);
      });
    }
    if (viewMode === "out") {
      return [...arr].sort((a, b) =>
        sortFlip ? a[0].dev - b[0].dev : b[0].dev - a[0].dev,
      );
    }
    const fn = SORT_KEY[sortSel];
    if (fn && (sortSel !== "Yield" || sortFlip)) {
      const asc = SORT_ASC.has(sortSel) !== sortFlip;
      arr = [...arr].sort((a, b) =>
        asc ? fn(a[0]) - fn(b[0]) : fn(b[0]) - fn(a[0]),
      );
    }
    return arr;
  }, [ops, search, classSel, platformSel, wfSel, viewMode, sortSel, sortFlip]);

  // Podium boxes and secondary ranks follow the same filtered population.
  // Never index top-3 sets by the unfiltered operator-array index.
  const visibleOperators = useMemo(() => ordered.map(([o]) => o), [ordered]);
  const tt = useMemo(() => computeTT(visibleOperators), [visibleOperators]);
  const rawRank = useMemo(() => rawRankMap(visibleOperators), [visibleOperators]);
  const metricRank = useMemo(() => {
    const result: Record<number, number> = {};
    visibleOperators.map((o, i) => [i, o.num.yield] as const)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .forEach(([i], rank) => { result[i] = rank + 1; });
    return result;
  }, [visibleOperators]);

  /* ---------- chrome state ---------- */
  /* railOn = right inspector rail visibility — explicit toggle only (VS
     Code panel pattern); the rail never reflows below the board. */
  const [railOn, setRailOn] = useState(true);
  const [acctPop, setAcctPop] = useState(false);
  const [ftrMin, setFtrMin] = useState(false);
  /* Narrow screens (owner 2026-10-21, same rule as WorkspaceShell): at <=1050px
     the board opens with both sidebars collapsed — stage full width, no pan.
     Tablets open them as overlay drawers (reopen tab / rail toggle); phones use
     MobileChrome's menu drawer instead. `phoneInit` is true in SSR and the
     first client render and CSS hides the panels while it is set (no flash). */
  const [phoneInit, setPhoneInit] = useState(true);
  useEffect(() => {
    if (typeof window.matchMedia === "function" && window.matchMedia("(max-width: 1050px)").matches) {
      setLeftOn(false);
      setRailOn(false);
    }
    setPhoneInit(false);
  }, []);
  useEffect(() => {
    if (!leftOn && !railOn) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || typeof window.matchMedia !== "function" || !window.matchMedia("(min-width: 761px) and (max-width: 1050px)").matches) return;
      setLeftOn(false);
      setRailOn(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [leftOn, railOn]);
  const isPhone = usePhone();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const onMobileSort = useCallback((v: string) => { setSortSel(v); setSortFlip(false); }, []);
  /* (owner 2026-10-08: the compare module's add-by-search input is gone —
     the module is a single button that routes to /compare.) */
  /* icon-set switcher (owner: "toggle through the icons — all 4 or 5
     sets") — cycles pixel / glyph / emoji / minimal / hex-badge rail
     treatments; defaults to the brand pixel set. */
  const [iconSet, setIconSet] = useRailIconSet();
  const [notifOpen, setNotifOpen] = useState(false);
  /* coming-soon votes (owner: "vote button for which gets built first") —
     local tally; wire to a real vote surface when one exists. */
  /* addendum 2026-10-08: the large history module's COMBO/SINGLE mode +
     selected metric are controlled here so the FiveStats rows (profile
     slide 2) can drive the expanded chart. */
  const [sigMode, setSigMode] = useState<"combined" | "individual">(
    "combined",
  );
  const [sigSel, setSigSel] = useState<SignalMetricKey>("YIELD");
  /* Adjustable sidebars (owner 2026-10-06): the ear-flap on each panel's
     inner edge is a VS Code sash — drag resizes via --lside-w/--rail-w CSS
     vars on .lbw-root; a sub-4px click counts as collapse instead. */
  const rootRef = useRef<HTMLDivElement | null>(null);
  const focusAfter = usePanelFocus(leftOn, railOn);
  const collapse = useCallback(
    (side: "l" | "r") => {
      focusAfter(side === "l" ? ".reopen-l" : ".reopen-r");
      if (side === "l") setLeftOn(false);
      else setRailOn(false);
    },
    [focusAfter],
  );
  const onDrag = useCallback(
    (side: "l" | "r") => (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      const root = rootRef.current;
      if (!root) return;
      const el = e.currentTarget.parentElement as HTMLElement;
      const startX = e.clientX;
      const startW = el.getBoundingClientRect().width;
      const varName = side === "l" ? "--lside-w" : "--rail-w";
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const w = Math.round(
          Math.min(480, Math.max(180, side === "l" ? startW + dx : startW - dx)),
        );
        root.style.setProperty(varName, `${w}px`);
      };
      const up = (ev: PointerEvent) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (Math.abs(ev.clientX - startX) < 4) {
          collapse(side);
        }
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    [collapse],
  );
  const stageRef = useRef<HTMLElement | null>(null);
  /* The tablecard is the board's single scroller (both axes) while the
     operator card is docked — see .stage-board in board-cols.css. */
  const tableCardRef = useRef<HTMLElement | null>(null);
  const acctRef = useRef<HTMLDivElement | null>(null);
  const snavRef = useRef<HTMLElement | null>(null);

  /* account popover closes on outside click (board.js) */
  useEffect(() => {
    if (!acctPop) return;
    const onDoc = (e: MouseEvent) => {
      if (
        acctRef.current &&
        e.target instanceof Node &&
        !acctRef.current.contains(e.target)
      ) {
        setAcctPop(false);
      }
    };
    document.addEventListener("click", onDoc);
    return () => document.removeEventListener("click", onDoc);
  }, [acctPop]);

  /* enterprise promo popover closes on outside click (same contract as
     the account popover) */

  const router = useRouter();
  const onWindowSel = useCallback(
    (label: string) => {
      setWindowSel(label);
      const slug = WINDOW_SLUG[label];
      if (!slug) return;
      if (onWindowChange) {
        onWindowChange(slug);
      } else {
        router.push(`/board/${slug}${wfSel === "hybrid" ? "" : `?mode=${wfSel}`}`);
      }
    },
    [onWindowChange, router, wfSel],
  );

  /* ---------- pagination (LB-19) — real slices, honest counts ----------
     lastPage derives from the LOADED rows (ordered.length): the population
     denominator is the full ranking scope, which the mount hydrates lazily.
     totalPages is the field horizon — a page target beyond the loaded rows
     on an incomplete field triggers fetchMore, and any chrome click while
     the last hydration failed retries it (429 soft-fail path). */
  const filtered = ordered.length !== ops.length;
  const fieldComplete = ops.length >= initial.totalOperators;
  const fieldState: LiveFieldStatus =
    fieldStatus ?? (fieldComplete ? "ready" : "idle");
  const lastPage = Math.max(1, Math.ceil(ordered.length / PAGE_SIZE));
  const totalPages = Math.max(1, Math.ceil(initial.totalOperators / PAGE_SIZE));
  /* the requested page can sit ahead of the loaded horizon while hydration
     is in flight — the display clamps to what's actually loaded until the
     fetch lands. */
  const pageNow = Math.min(Math.max(1, page), lastPage);
  const pageStart = (pageNow - 1) * PAGE_SIZE;
  // New page → start at its first row (the pager sits at the table's end).
  useEffect(() => {
    tableCardRef.current?.scrollTo({ top: 0 });
  }, [pageNow]);
  const pageRows = ordered.slice(pageStart, pageStart + PAGE_SIZE);
  /* phone (owner 2026-10-21): "Load more" instead of pagination — the card list
     shows the first `page` pages of the same `ordered` rows and the same
     onPage/fetchMore path hydrates the field (no extra fetches vs desktop). */
  const mobilePages = Math.max(1, page);
  const mobileRows = ordered.slice(0, mobilePages * PAGE_SIZE);
  const mobileHasMore = mobileRows.length < ordered.length || !fieldComplete;

  const onPage = useCallback(
    (n: number) => {
      const target = Math.min(Math.max(1, n), totalPages);
      setPage(target);
      if (!fetchMore) return;
      const needsRows = target * PAGE_SIZE > ops.length;
      if (fieldState === "error" || (!fieldComplete && needsRows)) {
        Promise.resolve(fetchMore(target))
          .then((rows) => {
            if (rows && rows.length) {
              setExtraOps((x) => [...x, ...rows]);
            }
          })
          .catch(() => {});
      }
    },
    [fetchMore, fieldComplete, fieldState, ops.length, totalPages],
  );

  /* ---------- client-side CSV export (the reference's .exp chrome, wired) —
     dumps the currently loaded + sorted + filtered field, not just the page. */
  const exportCsv = useCallback(() => {
    if (!ordered.length) return;
    const cell = (v: string | number | null | undefined): string => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = [
      "rank",
      "name",
      "codename",
      "handle",
      "class",
      "archetype",
      "yield",
      "leverage",
      "total_tokens",
      "total_tokens_exact",
      "scale_v",
      "cost_per_m",
      "efficiency",
      "movement_7d",
      "workflow_mode",
      "platform",
      "last_snapshot",
      "verification",
    ];
    const lines = ordered.map(([o], d) =>
      [
        d + 1,
        o.name,
        o.codename,
        o.handle,
        o.klass,
        o.archetype,
        o.yield,
        o.lev,
        o.total,
        o.num.total,
        Number.isFinite(o.scalev) && o.scalev >= 0 ? o.scalev.toFixed(2) : "",
        o.cost,
        o.eff,
        o.mv7 ?? "",
        o.wf ?? "",
        o.platform,
        o.last,
        o.verif,
      ]
        .map(cell)
        .join(","),
    );
    const blob = new Blob([head.join(",") + "\n" + lines.join("\n") + "\n"], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `signalaf-board-${initial.meta.window}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    track.boardShared("download", {
      window: initial.meta.window,
      format: "csv",
      rows: ordered.length,
    });
  }, [ordered, initial.meta.window]);

  /* account chip — prop override wins (demo); else real session state:
     loading → neutral, signed out → sign-in affordance, unlinked → claim,
     linked → name + live rank (current_rank.global via session.ts). */
  /* Ploy plan §9.1: clear a stale data-auth hint (cookie present but no
     session) so the signed-out strip shows; log one banner view per mount. */
  const bannerRef = useRef<HTMLDivElement | null>(null);
  const bannerLogged = useRef(false);
  useEffect(() => {
    if (!isHome || !session.loaded || session.signedIn || account) return;
    document.documentElement.removeAttribute("data-auth");
    if (!bannerLogged.current && bannerRef.current) {
      bannerLogged.current = true;
      liveTrack.bannerViewed();
    }
  }, [isHome, session.loaded, session.signedIn, account]);

  const acct = useMemo(() => {
    if (account)
      return {
        mode: "override" as const,
        name: account.name,
        rank: account.rank,
      };
    if (!session.loaded)
      return { mode: "loading" as const, name: "···", rank: "" };
    if (!session.signedIn)
      return { mode: "out" as const, name: "Sign in", rank: "→" };
    if (!session.codename)
      return { mode: "nolink" as const, name: "Unlinked", rank: "—" };
    return {
      mode: "in" as const,
      name: session.displayName ?? session.codename,
      rank: session.rank != null && session.rank > 0 ? `#${session.rank}` : "—",
    };
  }, [account, session]);

  const acctInitials =
    acct.mode === "out"
      ? "◎"
      : acct.mode === "loading"
        ? "··"
        : acct.name
            .split(/\s+/)
            .map((w) => w[0])
            .join("")
            .slice(0, 2)
            .toUpperCase() || "·";



  /* compare seed — the canonical /compare page takes ?a=<codename>; the
     in-board slot grid stays the reference's chrome (deeper compare is
     honestly stubbed — the CTA carries the selection). */
  const cmpHref = selOp
    ? `/compare?a=${encodeURIComponent(selOp.slug)}`
    : "/compare";

  const pop = initial.population;
  const fmode = initial.meta.generatedAt
    ? `live data · synced ${initial.meta.generatedAt}`
    : "fixture data";


  const railBody = (id: RailId) => {
    switch (id) {
      case "profile": {
        /* addendum 2026-10-08: one dated feed drives both the five
           minis and the large COMBO/SIGNAL module — built once here. */
        const statRows = fiveStatRows(
          selOp,
          profile,
          selDetail?.history ?? [],
          selDetail?.snapshots ?? [],
        );
        const sigSeries = Object.fromEntries(
          statRows.map((r) => [r.name, r.history]),
        ) as unknown as SignalSeries;
        /* real field reference = median of each op's latest yield trend
           point (the pre-addendum "field avg" line — Yield single only) */
        const latestYs = ops
          .map((o) => o.trend?.[o.trend.length - 1])
          .filter((v): v is number => v != null)
          .sort((a, b) => a - b);
        const fieldMedY = latestYs.length
          ? latestYs[Math.floor(latestYs.length / 2)]
          : null;
        /* operator profile (owner: swapped into the inspector rail) —
           tile + dual radar + earned block badges. The pop-out control
           was removed (owner pass 3: "remove this pop out") — the floating
           dock still opens from row/stage context and docks back via its
           own glyph. */
        return profile ? (
          docked ? (
            <>
              {session.signedIn && session.codename && userPicked && (
                <button type="button" className="ws-return-self" onClick={restoreMyProfile}>↶ MY PROFILE</button>
              )}
              <OperatorProfileTile d={profile} />
              {/* Primary actions belong immediately above the radar. Compare
                  only appears when an authenticated operator views someone
                  other than their own linked profile. If the owner is not in
                  this comparison field, use the selected operator alone. */}
              {selOp && (
                <ProfileActions
                  op={selOp}
                  showCompare={!!(session.signedIn && session.codename && session.codename !== selOp.codename)}
                  compareHref={session.codename && ownIndex >= 0
                    ? `/compare?a=${encodeURIComponent(session.codename)}&b=${encodeURIComponent(selOp.codename)}`
                    : cmpHref}
                />
              )}
              {/* owner 2026-10-22: radar + signal history back inline in
                  the rail (compact-box popup rolled back — the graphics
                  belong visible in the sidebar, not one click deep). */}
              <>
              {/* owner: the radar is its own box — it ends here, then a
                  separate AWARDS/BADGES box follows with three rotating
                  slides (awards → badges → medals) at display size. */}
              {/* LB-G15 approved two internal slides on one fixed
                  viewport. VISUAL = LB-G06 candidate-C dual signature
                  radar (solar operator over an ultraviolet same-axis
                  field median). STAT (owner 2026-10-08): numbered stats —
                  the operator's value + field rank per column, not the
                  sparkline strip. */}
              <ProfileSlides
                visual={
                  selOp ? (
                    <DualSignatureRadar
                      operator={sixFactsOf(selOp)}
                      raw={rawFactsOf(selOp)}
                      label={selOp.name}
                      roto={initial.radars ? { codename: selOp.codename, metric: initial.radars.metric, raw: initial.radars.raw } : undefined}
                    />
                  ) : (
                    <p className="drill-note">— SELECT AN OPERATOR</p>
                  )
                }
                stats={<ColumnRanks op={selOp} ops={ops} />}
              />
              {/* addendum 2026-10-08: the large history module —
                  COMBO = five normalized colored traces on one dated
                  axis (toggleable legend, hover inspector); SINGLE =
                  one metric expanded (Yield keeps its shaded area +
                  real field-median line). Fixed 271×215 footprint. */}
              <CombinedSignal
                series={sigSeries}
                mode={sigMode}
                selected={sigSel}
                onMode={setSigMode}
                onSelect={setSigSel}
                fieldMedianYield={fieldMedY}
              />
              {/* owner 2026-10-08: the compact sparklines relocate under
                  the large module as a rotating slide — one category's
                  trace at a time, 4s cadence, click → SINGLE expand. */}
              <LineCarousel
                rows={statRows}
                onSelect={(k) => {
                  setSigSel(k);
                  setSigMode("individual");
                }}
              />
              {/* owner 2026-10-22: graphics stay inline; the records +
                  ranks detail opens as a popup on demand. */}
              <RailDialog
                title={`OPERATOR DETAIL · ${selOp?.name ?? "—"}`}
                subtitle="COLUMN RANKS · RECORDS"
                hint="OPEN ▸"
                lazy
                dialogClass="prl-dialog--insp"
                trigger={
                  <span className="prl-sum mono">
                    <b>DETAIL · RECORDS</b>
                    <span className="mut">
                      {(selOp?.recs ?? []).length
                        ? `${selOp!.recs!.length} RECORD${selOp!.recs!.length === 1 ? "" : "S"}`
                        : "RECORDS · COLUMN RANKS"}
                    </span>
                  </span>
                }
              >
                <>
                  <ColumnRanks op={selOp} ops={ops} />
                  {(selOp?.recs ?? []).length ? (
                    <div className="trph">
                      {(selOp!.recs ?? []).slice(0, 3).map((r) => (
                        <div className="trph-r" key={r.metric}>
                          <span className="ti">🏆</span>
                          <span className="tm">{r.metric}</span>
                          <span className="tv">
                            #{r.rank} · {r.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="drill-note">
                      {selDetailStatus === "ready" ? "— NO RECORDS YET" : "— SYNCING…"}
                    </p>
                  )}
                </>
              </RailDialog>
                </>
            </>
          ) : (
            <button
              type="button"
              className="btn ghost lside-redock"
              onClick={toggleDock}
              title="dock the operator card back into the profile module"
            >
              ⇄ POPPED OUT — DOCK IT
            </button>
          )
        ) : (
          <div className="drill-note">
            {session.signedIn && selected === -2
              ? session.codename
                ? <>— YOUR OPERATOR IS NOT IN THIS RANKED WINDOW. <a href="/me">OPEN MY PROFILE →</a></>
                : <>— NO OPERATOR LINKED TO THIS ACCOUNT. <a href="/me/edit">FINISH PROFILE SETUP →</a></>
              : "— SELECT AN OPERATOR"}
          </div>
        );
      }
      case "field":
        /* HOT STATS (owner 2026-10-06): the static field grid duplicated
           the banner strip — the rail module now rotates one stat at a
           time from the same source, so nothing repeats visually. */
        return <HotStats stats={initial.fieldStats} />;
      case "hall": {
        return <MedalDeck medals={medals} ops={ops} onSelect={handleSelect} />;
      }
      case "compare":
        /* owner 2026-10-08: "turn compare operators into a single
           button… it'll redirect to the compare page" — the slot/search
           load-out is gone; one button routes to /compare, carrying the
           selected operator as ?a= when there is one. */
        return (
          <a className="btn" href={cmpHref}>
            COMPARE OPERATORS →
          </a>
        );
      case "movers":
        /* rotating movers (owner): auto-cycles 7D → 24H → HITL → AGENTIC
           views of the same field. */
        return (
          <RotatingMovers
            key={wfSel}
            ops={ops}
            server={initial.movers}
            boardMode={wfSel}
            onSelect={handleSelect}
          />
        );
      case "share":
        return profile ? (
          <SharePreview d={profile} population={pop} />
        ) : (
          <p className="drill-note">— SELECT AN OPERATOR</p>
        );
      case "honors":
        /* owner 2026-10-21: summary + OPEN popup of EVERYTHING earned (same
           derivation as the profile Badges tab — see lib/live/earned-marks).
           Replaces the auto-rotating three-slide deck that only showed six
           pixel badges, medal counts and five achievement cards. */
        return profile && selOp ? (
          <EarnedMarksModule
            key={selOp.codename}
            input={{
              /* standing + tokens prefer the profile's own board row
                 (selDetail.earned); the board row is the pre-load fallback */
              pct: selDetail?.earned?.percentile ?? selOp.pct ?? 0,
              totalTokens:
                selDetail?.earned?.processedTokens ?? numTotal(selOp),
              pending: selDetail?.earned?.pending,
              verif: selOp.verif,
              klass: selOp.klass,
              medals: selDetail?.earned?.medals,
              hall: selDetail?.earned?.hall,
              platformMarks: selDetail?.platformMarks,
              scoredSnapshots: selDetail?.scoredSnapshots,
            }}
          />
        ) : (
          <p className="drill-note">— SELECT AN OPERATOR</p>
        );
    }
  };

  /* left-sidebar modules — rendered in the desktop/tablet .lside and, on
     phones, inside MobileChrome's menu drawer (same nodes, one at a time). */
  const leftModules = (
    <>
      {/* owner 2026-10-06 (annotation): TOP MOVERS swaps places
          with OPERATOR PROFILE — movers live in the left sidebar
          under the banner; profile moved to the inspector rail. */}
      <div className="mod">
        <h3>
          <span className="sq"></span>
          TOP MOVERS · {wfSel === "agentic" ? "AUTO" : wfSel.toUpperCase()}
        </h3>
        <RotatingMovers
          key={wfSel}
          ops={ops}
          server={initial.movers}
          boardMode={wfSel}
          onSelect={handleSelect}
        />
      </div>
      {/* owner (pass 3): "hall of signal is supposed to be in the
          left sidebar" — spotlight + medal tally join the burners
          column. */}
      <div className="mod">
        <h3>
          <span className="sq"></span>HALL OF SIGNAL
        </h3>
        {railBody("hall")}
      </div>
      <BoardBriefings ops={ops} stats={initial.fieldStats} movers={initial.movers}
        hall={initial.hall} newestBadge={initial.newestBadge} newestPost={newestPost}
        leader={initial.featured ? { codename: initial.featured.codename, name: initial.featured.name } : null} />
    </>
  );

  return (
    <div
      ref={rootRef}
      className={`lbw-root ${lbwFontVars}`}
      data-theme={theme}
      suppressHydrationWarning
    >
      {/* no-flash theme init — applies ?theme=/stored theme to .lbw-root
          pre-paint (SSR always emits "green"); site <html> untouched. */}
      <script dangerouslySetInnerHTML={{ __html: LBW_THEME_INIT }} />
      <MobileChrome
        active="board"
        theme={theme}
        setTheme={setTheme}
        iconSet={iconSet}
        setIconSet={setIconSet}
        left={leftModules}
        leftTitle="BOARD"
      >
      <div
        className={`app${railOn ? "" : " no-rail"}${leftOn ? "" : " no-left"}`}
        data-board-workspace
        data-phone-init={phoneInit ? "" : undefined}
      >
        {/* left column: icon rail (owner 2026-10-06 — icons only, hover
            tooltips; signalaf mark = home; avatar at bottom = account/
            settings. Wiki/Blog/Enterprise added; Enterprise → /upsilon,
            the enterprise product surface). Collapse of the labeled
            sidebar is replaced by panel toggles, not a rail-mode. */}
        <aside className="srail min">
          {/* pixel mark (owner 2026-10-06: keep the 4-pixel signalaf mark
              for the board — the § glyph exists in app/icon.svg but the
              pixels are the board's brand). */}
          <nav className="snav" ref={snavRef}>
            <GroupedRailNav active="board" iconSet={iconSet} onBoard={() => {
              stageRef.current?.scrollTo({ top: 0 });
              tableCardRef.current?.scrollTo({ top: 0 });
            }} />
          </nav>
          <div className="sfoot">
            {/* panel toggles (owner @svg): live in the nav rail and appear
                ONLY when their panel is closed — reopen affordances. */}
            {!leftOn && (
              <button
                type="button"
                className="sbtn laybtn"
                data-tip="SHOW SIDEBAR"
                title="show left sidebar"
                aria-pressed={false}
                onClick={() => setLeftOn(true)}
              >
                <svg width="15" height="15" viewBox="0 0 13 13" aria-hidden="true">
                  <rect x="0.5" y="0.5" width="12" height="12" fill="none" stroke="currentColor" />
                  <rect x="1.5" y="2" width="3.5" height="9" fill="currentColor" stroke="none" />
                </svg>
              </button>
            )}
            {!railOn && (
              <button
                type="button"
                className="sbtn laybtn"
                data-tip="SHOW INSPECTOR"
                title="show inspector rail"
                aria-pressed={false}
                onClick={() => setRailOn(true)}
              >
                <svg width="15" height="15" viewBox="0 0 13 13" aria-hidden="true">
                  <rect x="0.5" y="0.5" width="12" height="12" fill="none" stroke="currentColor" />
                  <rect x="8" y="2" width="3.5" height="9" fill="currentColor" stroke="none" />
                </svg>
              </button>
            )}
            {/* icon-set cycler (owner: "toggle through the icons — all
                4 or 5 sets"): pixel → glyph → emoji → minimal → hex. */}
            {/* notification bell (owner): placeholder popover until the
                notifications/settings surface exists. */}
            <button
              type="button"
              className="sbtn laybtn"
              data-tip="NOTIFICATIONS"
              title="notifications"
              aria-expanded={notifOpen}
              onClick={(e) => {
                e.stopPropagation();
                setNotifOpen((v) => !v);
              }}
            >
              <svg className="gi" width="15" height="15" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M7 1.5C4.5 1.5 3 3.2 3 5.5c0 2.4-1 3-1 3h10s-1-.6-1-3c0-2.3-1.5-4-4-4Z" fill="none" stroke="currentColor" strokeWidth="1.2"/>
                <path d="M5.6 10.5a1.5 1.5 0 0 0 2.8 0" fill="none" stroke="currentColor" strokeWidth="1.2"/>
              </svg>
            </button>
            <div className="notifpop" hidden={!notifOpen}>
              {notifOpen && <span className="ap-item mut">— NOTHING YET · SIGNAL SOON</span>}
            </div>
            {/* owner (pass 3): theme swatches moved into the settings
                menu — the rail foot keeps only utility controls. */}
            <div className="sacct" ref={acctRef}>
              {/* owner: neutral mark when signed out; when signed in the
                  avatar becomes the user's highest achieved block badge.
                  LB-G09 candidate-A: the mark is the linked operator's
                  exact name-row badge, bound by session.codename — never
                  a display-name match, never a generic verified fallback
                  (that would mint an unearned badge). */}
              <button
                className="avatar"
                title="account — settings"
                aria-label="Account"
                aria-haspopup="dialog"
                aria-expanded={acctPop}
                aria-controls="workspace-account-options"
                data-tip={acct.mode === "out" ? "SIGN IN" : acct.name}
                onClick={(e) => {
                  e.stopPropagation();
                  setNotifOpen(false);
                  setAcctPop((v) => !v);
                }}
              >
                {acct.mode === "in" && session.pixelBadge
                  ? <PixelBadge name={session.pixelBadge} /> : acctInitials}
              </button>
              <div id="workspace-account-options" className="acctpop" hidden={!acctPop}>
                {acctPop && <WorkspaceAccountOptions mode={acct.mode} name={acct.name}
                  theme={theme} setTheme={setTheme} iconSet={iconSet} setIconSet={setIconSet} close={() => setAcctPop(false)} />}
              </div>
            </div>
          </div>
        </aside>

        <div className="maincol">
          {/* owner 2026-10-06: no single-bar header — four columns only
              (rail | sidebar | stage | inspector). The title moved to the
              stage top; panel toggles live in the icon rail and appear
              only when their panel is closed. */}

          <div className={`mid${peekCodename ? " peek" : ""}`}>
            {/* tablet: an open sidebar is an overlay drawer — tap the scrim to close */}
            {(leftOn || railOn) && (
              <button type="button" className="m-tscrim" aria-label="Close panel" tabIndex={-1}
                onClick={() => { setLeftOn(false); setRailOn(false); }} />
            )}
            {/* owner 2026-10-21: collapsed panels leave a labelled accent tab on
                the stage edge (the rail-foot toggles alone were easy to miss). */}
            {!leftOn && (
              <PanelReopenTab side="l" label="SIDEBAR" controls="lbw-left-panel" onOpen={() => { focusAfter(".edge-l"); setLeftOn(true); }} />
            )}
            {!railOn && (
              <PanelReopenTab side="r" label="OPERATOR" controls="lbw-right-panel" onOpen={() => { focusAfter(".edge-r"); setRailOn(true); }} />
            )}
            {/* left sidebar (owner 2026-10-06): banner + operator profile —
                VS Code side-panel anatomy, toggled by the title-bar glyph. */}
            <aside id="lbw-left-panel" className="lside">
              {/* ear-flap (owner): ghost tab mid-edge — click collapses the
                  sidebar, drag resizes it (VS Code sash pattern). */}
              <button
                type="button"
                className="edge edge-l"
                title="collapse sidebar · drag to resize"
                aria-label="collapse left sidebar; drag to resize"
                aria-expanded="true"
                aria-controls="lbw-left-panel"
                data-label="HIDE"
                onPointerDown={onDrag("l")}
                onClick={(e) => { if (e.detail === 0) collapse("l"); }}
              >
                ◂
              </button>
              {/* single fixed header line — one centered label per column
                  (owner 2026-10-06): SIGNALAF over the left column; its own
                  sidebar sub-header is BURNERS, BUILDERS & 10XERS. */}
              <div className="colhead">SIGNALAF</div>
              <div className="railhead"><span className="rh-t">BURNERS, BUILDERS &amp; 10XERS</span></div>
              <div className="rail">
                {/* owner 2026-10-21: on phones MobileChrome's drawer owns the modules; never mount a second copy */}
                {isPhone ? null : leftModules}
              </div>
            </aside>

            <div className="stagecol">
              {/* page title — stage top, centered over the board column
                  (the top chrome bar is gone; the title is the page h1). */}
              <div className="stitle">
                <div className="stitle-main">
                  <h1 className="pagetitle">
                    {heading?.a ?? COPY.heroTitleA}
                    <em>{heading?.b ?? COPY.heroTitleB}</em>
                  </h1>
                </div>
                {/* owner 2026-10-21: site-wide search at the right end of the title
                    row (navigates); the board table filter stays in the filter bar */}
                <GlobalSearch label="SigRank search — operators and pages" placeholder="SIGRANK SEARCH" />
              </div>
              {/* owner 2026-11-12 + Ploy plan §9.1: homepage-only strip for
                  signed-out visitors. It is in the server HTML (crawlers and
                  first paint get it); the AUTH_HINT script in app/layout.tsx
                  hides .signed-out-only before paint when a session cookie
                  exists, and it unmounts once the session check says signed in. */}
              {isHome && (acct.mode === "loading" || acct.mode === "out") && (
                <div className="board-disclosure signed-out-only" ref={bannerRef}>
                  <p className="bd-lead">
                    Operators ranked by how efficiently they use tokens, not how many.
                  </p>
                  <p className="bd-sub">
                    Where would you place among the {archiveCountLabel()}? Run{" "}
                    <code>npx sigrank</code> to see your Yield.{" "}
                    <Link href="/board/history" onClick={() => liveTrack.bannerCtaClicked({ target: "archive" })}>
                      See the archive →
                    </Link>
                  </p>
                </div>
              )}
              {/* filter bar — breaks at leaderboard edge */}
              <div className="fbar">
                <div className="board-filter-controls" role="group" aria-label="Leaderboard filters">
                <div className="seg">
                  <button
                    className={wfSel === "hitl" ? "on" : ""}
                    onClick={() => {
                      setWfSel("hitl");
                      liveTrack.modeChanged("hitl");
                    }}
                  >
                    HITL
                  </button>
                  <span className="sep"></span>
                  <button
                    className={wfSel === "hybrid" ? "on" : ""}
                    onClick={() => {
                      setWfSel("hybrid");
                      liveTrack.modeChanged("hybrid");
                    }}
                  >
                    Hybrid
                  </button>
                  <span className="sep"></span>
                  <button
                    className={wfSel === "agentic" ? "on" : ""}
                    onClick={() => {
                      setWfSel("agentic");
                      liveTrack.modeChanged("agentic");
                    }}
                  >
                    <span title="Agency — includes unresolved workflow candidates; not a verified automation claim">Agency</span>
                  </button>
                </div>
                {/* owner 2026-10-06: dropdown labels removed — the selects
                    are self-describing; dropping .fl killed the dead space.
                    SORT select removed too — every column header sorts now;
                    the ▲▼ chip was dropped too (owner 2026-10-21); clicking the
                    active column header flips direction. */}
                <span className="fb">
                  <select
                    aria-label="Window"
                    title={`Window: ${windowSel}`}
                    value={windowSel}
                    onChange={(e) => onWindowSel(e.target.value)}
                  >
                    {CONTROLS.windows.map((o) => (
                      <option key={o}>{o}</option>
                    ))}
                  </select>
                </span>
                <span className="fb">
                  <select
                    aria-label="Platform"
                    title={`Platform: ${platformSel}`}
                    value={platformSel}
                    onChange={(e) => setPlatformSel(e.target.value)}
                  >
                    {CONTROLS.platforms.map((o) => (
                      <option key={o} value={o}>{o === "All Platforms" ? "Platform" : o}</option>
                    ))}
                  </select>
                </span>
                <span className="fb">
                  <select
                    aria-label="Class"
                    title={`Class: ${classSel}`}
                    value={classSel}
                    onChange={(e) => setClassSel(e.target.value)}
                  >
                    {CONTROLS.classes.map((o) => (
                      <option key={o} value={o}>{o === "All Classes" ? "Class" : o}</option>
                    ))}
                  </select>
                </span>
                </div>
                <div className="board-filter-actions" role="group" aria-label="Leaderboard view and exports">
                      <div className="seg pgn-seg">
                        <button
                          aria-pressed={colMode === "metrics"}
                          className={colMode === "metrics" ? "on" : ""}
                          onClick={() => setColMode("metrics")}
                        >
                          Metrics
                        </button>
                        <span className="sep"></span>
                        <button
                          aria-pressed={colMode === "raw"}
                          className={colMode === "raw" ? "on" : ""}
                          onClick={() => setColMode("raw")}
                        >
                          Raw
                        </button>
                      </div>
                      <span className="pages">
                        {[1, 2, 3]
                          .filter((n) => n <= lastPage)
                          .map((n) => (
                            <button
                              key={n}
                              className={pageNow === n ? "on" : ""}
                              aria-current={pageNow === n ? "page" : undefined}
                              onClick={() => onPage(n)}
                            >
                              {n}
                            </button>
                          ))}
                        {pageNow > 3 && pageNow < lastPage && (
                          <button
                            className="on"
                            aria-current="page"
                            onClick={() => onPage(pageNow)}
                          >
                            {pageNow}
                          </button>
                        )}
                        {lastPage > 3 && (
                          <button
                            aria-label="Next page"
                            title="Next page"
                            disabled={page >= totalPages}
                            onClick={() => onPage(page + 1)}
                          >
                            …
                          </button>
                        )}
                        {lastPage > 3 && (
                          <button
                            className={pageNow === lastPage ? "on" : ""}
                            aria-current={
                              pageNow === lastPage ? "page" : undefined
                            }
                            onClick={() => onPage(lastPage)}
                          >
                            {lastPage}
                          </button>
                        )}
                      </span>
                      <div className="board-share">
                        <UnifiedShare
                          title="SignalAF · Live AI Operator Leaderboard"
                          href="/board/all"
                          compact
                          extras={<>
                            <button type="button" className="exp" disabled={ordered.length === 0}
                              title="Export the loaded and sorted field as CSV" onClick={exportCsv}>
                              ⬇ EXPORT CSV
                            </button>
                            <BoardShotButton tableRef={tableCardRef} filters={{
                              window: windowSel,
                              platform: platformSel,
                              classFilter: classSel,
                              sort: sortSel,
                              colMode,
                              page: pageNow,
                              lastPage,
                            }} />
                          </>}
                        />
                      </div>
                </div>
              </div>

              {/* phone (owner 2026-10-21): sticky bar over the card list; the
                  desktop filter bar above is hidden by CSS at <=760px */}
              {isPhone && (
                <BoardMobileBar
                  wfSel={wfSel}
                  onWf={(w) => { setWfSel(w); liveTrack.modeChanged(w); }}
                  filtersOpen={filtersOpen}
                  onOpenFilters={() => setFiltersOpen(true)}
                  windowSel={windowSel}
                  onWindow={onWindowSel}
                  platformSel={platformSel}
                  onPlatform={setPlatformSel}
                  classSel={classSel}
                  onClass={setClassSel}
                  sortSel={sortSel}
                  onSort={onMobileSort}
                  colMode={colMode}
                  onColMode={setColMode}
                  search={search}
                  onSearch={setSearch}
                  matchCount={ordered.length}
                />
              )}
              <main
                className={(profile && !docked) || isPhone ? "stage" : "stage stage-board"}
                ref={stageRef}
                data-board-stage
              >
                <div className="board">
                  {/* LB-03/04/05 operator dock (starts docked in rail) */}
                  {profile && !isPhone && (
                    <OperatorDock
                      key={selected}
                      d={profile}
                      docked={docked}
                      onToggleDock={toggleDock}
                      population={pop}
                      detail={selDetail}
                      detailStatus={selDetailStatus}
                      radarBaseline={radarBaseline}
                      radarField={initial.radars?.dock}
                    />
                  )}

                  {/* LB-10/11/12 leaderboard table — center stage */}
                  {isPhone && (
                    <section className="bm-cards" aria-label="Leaderboard">
                      <BoardCards
                        rows={mobileRows}
                        colMode={colMode}
                        viewMode={viewMode}
                        ownCodename={session.codename}
                        showYou={acct.mode === "out"}
                      />
                      <div className="bm-more">
                        {ordered.length === 0 ? (
                          <p className="bm-status" role="status">
                            {fieldState === "loading"
                              ? "⟳ Syncing field…"
                              : filtered
                                ? "No rows match the current filter"
                                : "No operators in this scope"}
                          </p>
                        ) : (
                          <p className="bm-status" role="status">
                            Showing {mobileRows.length.toLocaleString()} of{" "}
                            {filtered ? `${ordered.length.toLocaleString()} filtered` : pop.count.toLocaleString()} operators
                            {fieldState === "loading" ? " · ⟳ syncing" : ""}
                          </p>
                        )}
                        {fieldState === "error" && (
                          <p className="bm-status err" role="alert">Field sync failed. Tap Load more to retry.</p>
                        )}
                        {mobileHasMore && (
                          <button type="button" onClick={() => onPage(mobilePages + 1)}>
                            Load more
                          </button>
                        )}
                      </div>
                    </section>
                  )}
                  {!isPhone && (
                  <section className="tablecard" ref={tableCardRef}>
                    <table className="board-t" data-mode={colMode}>
                      <thead>
                        <BoardHead
                          mode={colMode}
                          sortKey={sortSel}
                          sortDir={
                            SORT_ASC.has(sortSel) !== sortFlip
                              ? "asc"
                              : "desc"
                          }
                          onSort={onSortColumn}
                        />
                      </thead>
                      <tbody>
                        {/* Ghost "You" row for signed-out visitors, above #1 on page 1 */}
                        {acct.mode === "out" && pageStart === 0 && <YouRow />}
                        {pageRows.map(([o, i], d) => (
                          <BoardRow
                            key={`${i}-${o.codename}`}
                            o={o}
                            i={i}
                            r={pageStart + d + 1}
                            viewMode={viewMode}
                            colMode={colMode}
                            tt={tt}
                            rawRank={rawRank[pageStart + d] ?? pageStart + d + 1}
                            metricRank={metricRank[pageStart + d] ?? pageStart + d + 1}
                            metricIndex={pageStart + d}
                            selected={selected === i}
                            onSelect={handleSelect}
                            onPeek={handlePeek}
                          />
                        ))}
                        {ordered.length === 0 && (
                          <tr className="board-empty">
                            <td colSpan={colMode === "metrics" ? 15 : 12}>
                              {fieldState === "loading"
                                ? "⟳ SYNCING FIELD…"
                                : filtered
                                  ? "— NO ROWS MATCH THE CURRENT FILTER"
                                  : "— NO OPERATORS IN THIS SCOPE"}
                            </td>
                          </tr>
                        )}
                        {(wfSel !== "hitl") && (pageNow === lastPage || ordered.length === 0) && (
                          <>
                            {signupSummary?.members.map((member) => (
                              <tr key={"registered-position-" + member.position}
                                className="unranked-member"
                                data-member-position={member.position}>
                                <td className="pin pin-rank">
                                  <div className="ranks">
                                    <span className="r-main">{member.position}</span>
                                    <span className="r-sub">UR</span>
                                  </div>
                                </td>
                                <td className="l pin pin-op">
                                  <div className="op">
                                    <span className="av" style={avatarStyle(member.position - 1)}>
                                      {member.avatar_url ? (
                                        // eslint-disable-next-line @next/next/no-img-element
                                        <img src={member.avatar_url} alt={avatarAlt(member.display_label)} loading="lazy" />
                                      ) : (member.display_label.charAt(0).toUpperCase() || "◌")}
                                    </span>
                                    <span>
                                      <span className="nm" title={member.location ? `${member.display_label} · ◍ ${member.location}` : member.display_label}>
                                        {member.profile_slug ? (
                                          <Link className="nmtxt" rel={urMemberProfileRel(member)} href={"/user/" + encodeURIComponent(member.profile_slug)}>
                                            {member.display_label}
                                          </Link>
                                        ) : <span className="nmtxt">{member.display_label}</span>}
                                      </span>
                                      <br />
                                      <span className="hd">
                                        {member.handle?.startsWith("@") ? member.handle : (member.profile_slug ?? "PRIVATE")}
                                        {" · "}<span className="tag">UR</span>
                                      </span>
                                    </span>
                                  </div>
                                </td>
                                <td className="l">
                                  <span className="op-trend" title="No ranked Signa Rate history" aria-hidden="true" />
                                </td>
                                {Array.from({ length: colMode === "metrics" ? 11 : 8 }, (_, k) => (
                                  <td key={k} className="unranked-na">—</td>
                                ))}
                                {colMode === "raw" && <td className="unranked-na">—</td>}
                                {colMode === "metrics" && (
                                  <>
                                    <td className="unranked-na">—</td>
                                  </>
                                )}
                              </tr>
                            ))}
                          </>
                        )}
                      </tbody>
                    </table>
                    <div className="pgn">
                      <span className="pgl">
                        {ordered.length === 0 ? (
                          <>
                            {ops.length === 0
                              ? "No operators on this board"
                              : "No rows match the current filter"}
                          </>
                        ) : (
                          <>
                            Showing {pageStart + 1}–
                            {pageStart + pageRows.length} of{" "}
                            {filtered
                              ? `${ordered.length.toLocaleString()} filtered`
                              : pop.count.toLocaleString()}{" "}
                            operators
                          </>
                        )}{" "}
                        · {pop.tag}
                        {fieldState === "loading" && (
                          <span className="pgstat" role="status">
                            {" "}
                            · ⟳ SYNCING FIELD…
                          </span>
                        )}
                        {fieldState === "error" && (
                          <span className="pgstat pgerr" role="alert">
                            {" "}
                            · FIELD SYNC FAILED — CLICK A PAGE TO RETRY
                          </span>
                        )}
                      </span>

                    </div>
                  </section>
                  )}
                  {stageFooter}
                </div>
              </main>
            </div>

            {/* owner 2026-10-08 — aux quickview rail: pops in between the
                stage and the inspector when a row's peek glyph (or
                Alt+click) names another operator. Nothing else unmounts;
                Esc or ✕ restores the three-column grid. */}
            {peekCodename && peekOp && peekProfile && (
              <PeekPanel
                op={peekOp}
                profile={peekProfile}
                ops={ops}
                statRows={peekStatRows}
                detailStatus={peekDetailStatus}
                selSlug={selOp?.slug ?? null}
                onClose={() => setPeekCodename(null)}
                radars={initial.radars}
              />
            )}

            {/* right rail: heading + swappable modules (share, movers,
                compare, field, hall — owner 2026-10-06 IA) */}
            <aside id="lbw-right-panel" className="railcol">
              <button
                type="button"
                className="edge edge-r"
                title="collapse inspector · drag to resize"
                aria-label="collapse inspector rail; drag to resize"
                aria-expanded="true"
                aria-controls="lbw-right-panel"
                data-label="HIDE"
                onPointerDown={onDrag("r")}
                onClick={(e) => { if (e.detail === 0) collapse("r"); }}
              >
                ▸
              </button>
              <div className="colhead">SIGRANK</div>
              <div className="railhead"><span className="rh-t">OPERATOR</span></div>
              <div className="rail">
                {visibleRail.map((id) =>
                  (
                    <div className="mod" key={id}>
                      <h3>
                        <span className="sq"></span>
                        {id === "movers" ? "TOP MOVERS · " + (wfSel === "agentic" ? "AUTO" : wfSel.toUpperCase()) : RAIL_TITLE[id]}
                        <span className="mvbtns">
                          <button
                            className="mvbtn"
                            title="move up"
                            onClick={() => moveModule(id, -1)}
                          >
                            ▲
                          </button>
                          <button
                            className="mvbtn"
                            title="move down"
                            onClick={() => moveModule(id, 1)}
                          >
                            ▼
                          </button>
                          <button
                            className="xbtn"
                            title="hide module"
                            onClick={() => hideModule(id)}
                          >
                            ✕
                          </button>
                        </span>
                      </h3>
                      {railBody(id)}
                    </div>
                  ),
                )}
                <div className={`rtray${hiddenIds.length ? "" : " rhide"}`}>
                  <span className="rl">HIDDEN MODULES</span>
                  {railOrder
                    .filter((id) => id in RAIL_TITLE && hiddenIds.includes(id))
                    .map((id) => (
                      <button
                        key={id}
                        className="rbtn"
                        onClick={() => restoreModule(id)}
                      >
                        {RAIL_TITLE[id]}
                      </button>
                    ))}
                </div>
              </div>
            </aside>
          </div>

          {/* collapsible footer */}
          <footer className={`ftr${ftrMin ? " min" : ""}`}>
            <button className="fmin" onClick={() => setFtrMin((v) => !v)}>
              {ftrMin ? "▸ LINKS" : "▾ LINKS"}
            </button>
            <div className="flinks">
              <Link href="/board/all">LEADERBOARD</Link>
              <a href={cmpHref}>COMPARE</a>
              <a href="/hall">HALL</a>
              <a href="/me">PROFILE</a>
              {/* WRAPPED dropped — no production surface ships under that
                  name; SHARE renders only when a real /s/<codename> share
                  target exists (no dead "#" anchors). */}
              {selOp && (
                <a href={`/s/${encodeURIComponent(selOp.slug)}`} rel="nofollow">SHARE</a>
              )}
              <span className="sep">·</span>
              <a href="/methodology">METHODOLOGY</a>
              <a href="/developers">API</a>
              <a href="/privacy">PRIVACY</a>
              <a href="https://www.npmjs.com/package/sigrank">npx sigrank</a>
            </div>
            <span className="fsig">
              SIGNALAF × SIGRANK · <span>{fmode}</span> · POWERED BY MO§ES™ ·{" "}
              <span>{COPY.privacy.toUpperCase()}</span>
            </span>
          </footer>
        </div>
      </div>
      {isPhone && (
        <BoardFilterSheet
          open={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          windowSel={windowSel}
          onWindow={onWindowSel}
          platformSel={platformSel}
          onPlatform={setPlatformSel}
          classSel={classSel}
          onClass={setClassSel}
          sortSel={sortSel}
          onSort={onMobileSort}
          colMode={colMode}
          onColMode={setColMode}
          search={search}
          onSearch={setSearch}
          matchCount={ordered.length}
        />
      )}
      </MobileChrome>
    </div>
  );
}

export default LiveBoardWorkspace;
