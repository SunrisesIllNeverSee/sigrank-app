/**
 * lib/board/live-types.ts — the typed contract between the live-board
 * projection (lib/board/live-projection.ts) and the frozen reference
 * workspace (components/live/*).
 *
 * Reference Implementation v1 (live-board-prototype, tag reference-v1) is the
 * visual/interaction contract. `LiveOperator` deliberately keeps the
 * prototype's compact key names so the workspace logic ports verbatim
 * (numvOf compact-number parsing, RMAX field normalization, opRadar).
 *
 * INVARIANTS (owner 2026-10-05, PHASE2B_IMPLEMENTATION_PLAN.md):
 *   - Live population ≠ reference/seed population — denominators never conflate.
 *   - All aggregates (fieldStats, movers, hall, fieldMax) derive from the FULL
 *     ranking scope for the window — never from a paginated subset.
 *   - The live denominator is the same-scope ranked count — never a fixed
 *     constant (e.g. never hard-code 1,660).
 *   - Non-compounding rows render "—" via their canonical metrics; do not
 *     synthesize zeros.
 *   - Canonical metrics only (Υ/SNR/Velocity/Leverage/10xDEV/ScaleV/Efficiency/
 *     OpRatio/Cost/raw pillars/movement/exact throughput). Legacy word-system
 *     serializer fields are NOT bound here.
 */

import type { RadarField } from "@/lib/radar/points";

/** Compact metric cell as rendered by the reference workspace. */
export interface LiveOperator {
  /** Codename verbatim — the identity key + share slug (slug === codename).
   *  On live data codenames are `signal-…` slugs, NOT human names — never
   *  render this as the primary identity. */
  codename: string;
  /** operator_id, server-side only: used by the integrity-mark feed and stripped before the payload ships. */
  oid?: string;
  /** Window + flag count of the operator's latest signed integrity block (flag-gated; absent when off). */
  integrityWindow?: string | null;
  integrityFlags?: number | null;
  /** Share slug — identical to codename (API codename verbatim). */
  slug: string;
  /** Primary display identity — operatorDisplayName() (display_name ??
   *  codename). This is the name the operator picked; rows/dock/featured
   *  render it as the headline, codename becomes the secondary identity. */
  name: string;
  /** Resolved display handle, e.g. "@name" when a platform handle is set. */
  handle: string;
  /** Public avatar URL (Supabase Storage upload; privacy-gated like
   *  location — null when unset or profile_visibility gates it). Rendered
   *  in place of the gradient-initial tile when present (owner 2026-10-06:
   *  "why aren't the user icons showing people pictures"). */
  avatarUrl?: string | null;
  pixelBadge?: string | null;
  /** Operator-supplied public location (city/country, free string) —
   *  production parity with the legacy board's `◍ <location>` tertiary
   *  line. Flows operators_public.location → LeaderboardRow.operator.
   *  location; null when unset or when profile_visibility gates it off
   *  (mappers.ts priv check). Reference-v1 had no such field. */
  location?: string | null;
  /** Display class label, e.g. "POWER II". */
  klass: string;
  /** Canonical build-archetype key (build-archetypes.ts classifier). */
  archetype: string;
  /** Claimed profile. */
  claimed: boolean;
  /** /user/<codename> is index-eligible (lib/seo/indexing-policy.ts). Links to
   *  profiles that are not get rel=nofollow. Absent = not known eligible. */
  indexable?: boolean;
  /** Non-compounding row — canonical metrics render "—". */
  nc: boolean;
  /** Workflow mode tag when resolved ("hitl" | "agentic" | "hybrid"), else null. */
  wf: "hitl" | "agentic" | "hybrid" | null;
  /** Provisional UI default only: no evidence-backed workflow mode. */
  wfProvisional?: boolean;
  /** Submitted platforms, excluding the multi rollup. */
  platforms?: string[];
  /** Total tokens observed, compact-formatted ("34.2B"). */
  total: string;
  /** Υ Yield, compact-formatted for existing profile/card surfaces. */
  yield: string;
  /** Full two-decimal Υ cell, scoped only to the hardened table. */
  tableYield?: string;
  /** Full two-decimal efficiency cell, scoped only to the table. */
  tableEff?: string;
  /** Complete three-term operating-ratio cell; legacy display stays unchanged. */
  opratioFull?: string | null;
  /** Signal-to-noise ratio [0,1]. */
  snr: number;
  /** Velocity (output / input). */
  vel: number;
  /** Leverage (cache_read / input), formatted "132,202.1×". */
  lev: string;
  /** 10xDEV = log10(Leverage). */
  dev: number;
  /** Percentile [0,100] within the live field for this scope. */
  pct: number;
  /** Scale V. */
  scalev: number;
  /** Rank movement over trailing 24h (signed, may be null). */
  mv24: number | null;
  /** Rank movement over trailing 7d — the locked momentum semantic. */
  mv7: number | null;
  /** Exact calendar prompt throughput rate, e.g. "9.4M/d" (null when absent). */
  ptpd: string | null;
  /** Numerically exact processed tokens per calendar day if time bounds exist. */
  ptpdExact?: number | null;
  /** Exact calendar output throughput rate (null when absent). */
  otpd: string | null;
  /** Operating ratio "132202:1" (null when absent). */
  opratio: string | null;
  /** Raw pillars, compact-formatted. */
  raw: { i: string; o: string; cr: string; cw: string };
  /** Σ TOTAL pillar sub-line — the I/O/W/R composition rendered under the
   *  total cell (production parity; reference-v1 dropped it). Same
   *  telemetry + compact() formatting as `raw` — keys follow the prod
   *  label order (w = cache-write/cache_create, r = cache-read). Null on
   *  nc rows per the owner spec; OPTIONAL so hand-built LiveOperator
   *  fixtures (demo.tsx) and detail patches stay valid. */
  pillars?: { i: string; o: string; w: string; r: string } | null;
  /** Yield history series (most recent points, oldest → newest). May be empty. */
  trend: number[];
  /** Record/hall entries for this operator. EMPTY in the initial SSR payload —
   *  populated by lazy drill-down enrichment (WS-4: /operators/{codename}/records
   *  fetched on selection, never bulk-loaded into the board state). */
  recs: { metric: string; rank: number; value: string; window: string }[];
  /** Drill-down sub-line (class/archetype/records context). */
  sub: string;
  /** Verification status verbatim ("verified" | "unverified" | …). */
  verif: string;
  /** Supporter tier ("free" | tier key). */
  supporter: string;
  /** Human delta copy, e.g. "+8 spots vs 7d" (derived from mv7). */
  delta: string;
  /** Last snapshot date, short display form. */
  last: string;
  /** Last snapshot date as real ISO YYYY-MM-DD (sort key — `last` is an
   *  MM/DD/YY string that mis-sorts across a year boundary). Optional so
   *  hand-built fixtures stay valid. */
  lastIso?: string | null;
  /** Account age in days. */
  age: number;
  /** Lifetime turns/messages count. */
  msgs: number;
  /** Cost per million tokens, display ("$0.42"). */
  cost: string;
  /** Efficiency display ("33.8K" — tokens per dollar or canonical eff). */
  eff: string;
  /** Primary platform key ("claude" | "codex" | "multi" | …). */
  platform: string;
  /** Server-projected raw numerics for math paths (sort, radar, field
   *  normalization). The compact display strings above remain the rendered
   *  values (reference-v1 renders them verbatim and re-parses via numvOf);
   *  `num` exists so production math never needs to re-parse a formatted
   *  string when an exact value is available. */
  num: {
    yield: number;
    lev: number;
    total: number;
    cost: number;
    eff?: number;
    i?: number;
    o?: number;
    cw?: number;
    cr?: number;
    snr?: number;
    velocity?: number;
    dev?: number;
  };
}

/** Field-strip stat cell (FIELD_STATS equivalent). */
export interface FieldStat {
  /** Stat key, e.g. "total_operators", "median_yield". */
  field: string;
  /** Display value. */
  value: string;
}

/** Movers-rail entry — derived from the FULL scope's movement_7d. */
export interface MoverEntry {
  codename: string;
  slug: string;
  handle: string;
  klass: string;
  mv7: number;
  delta: string;
}

/** Hall-of-Signal teaser entry. */
export interface HallEntry {
  /** Display record line, e.g. "TransVaultOrigin — 0.9694". */
  value: string;
  codename?: string;
  metric?: string;
  /** Award date (YYYY-MM-DD) from operator_badges.awarded_at, when present. */
  date?: string;
}

/** Featured-operator summary (rank-1 context block). */
export interface FeaturedOperator {
  /** Codename verbatim — identity key for lookup/share (NEVER match featured
   *  operators by display name; names collide, codenames don't). */
  codename: string;
  name: string;
  handle: string;
  rank: number;
  klass: string;
  archetype: string;
  yield: string;
  delta: string;
  blurb: string;
}

/** Full-scope maxima for radar normalization (client RMAX equivalent). */
export interface FieldMaxima {
  yield: number;
  lev: number;
  vel: number;
  snr: number;
  dev: number;
  scalev: number;
}

/** Live population descriptor — the same-scope ranked denominator. */
export interface LivePopulation {
  /** Ranked operators in this scope — the live denominator. */
  count: number;
  /** Display tag, e.g. "LIVE FIELD · ALL-TIME". */
  tag: string;
}

/** Provenance block for the workspace header/footer. */
export interface LiveMeta {
  window: string;
  generatedAt: string;
  ruleset: string | null;
  source: string;
}

/**
 * The initial SSR payload for /board/[window]. `operators` carries the first
 * page; all aggregate members are computed from the FULL scope server-side.
 */
export interface LiveBoardInitialState {
  meta: LiveMeta;
  operators: LiveOperator[];
  population: LivePopulation;
  fieldStats: FieldStat[];
  movers: MoverEntry[];
  hall: HallEntry[];
  /** Most recently awarded public badge in the field (operator_badges
   *  awarded_at ordering; private operators excluded). Null when none. */
  newestBadge?: { codename: string; name: string; badge: string; date: string } | null;
  featured: FeaturedOperator | null;
  /** Full-scope maxima — radar/rail normalization must use these, not the
   *  maxima of `operators` (which may be a paginated subset). */
  fieldMax: FieldMaxima;
  /** Total ranked rows available for the client to page through (may exceed
   *  operators.length when pagination applies). */
  totalOperators: number;
  /** All-time roto radars (lib/radar/points), set by the board page only.
   *  Radars do not follow the window yet (owner 2026-10-22). */
  radars?: BoardRadars;
}

/** Board radars scored over the all-time live field. */
export interface BoardRadars {
  dock: RadarField;
  metric: RadarField;
  raw: RadarField;
}
