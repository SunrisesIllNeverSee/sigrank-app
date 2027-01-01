/**
 * lib/data/queries.ts — the async DB read facade.
 *
 * Every page / route that needs operator data calls these functions (via the
 * `@/lib/data` barrel); none import Supabase directly. Each follows the same
 * contract:
 *
 *     const sb = getSupabaseServer()
 *     if (!sb) return <fallback>          // no creds → deterministic fallback
 *     try { ...query...; return mapped }  // live data
 *     catch { return <fallback> }         // query error → graceful fallback
 *
 * So the app always builds and renders with no creds present, and degrades
 * gracefully on any Supabase failure. Raw rows are shaped by lib/data/mappers;
 * the no-DB/error path is lib/data/fallback. All functions are async.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getSupabaseServer,
  getSupabaseService,
} from "@/lib/infra/supabase/server";
import { classToTierId, DISPLAY_METRICS, DISPLAY_RAW, REWARDS } from "@/lib/identity/canon-ids";
import type { SignalClass } from "@/components/sigrank/types";
import {
  MOCK_CLASS_DISTRIBUTION,
  MOCK_COUNTRIES,
  MOCK_HALL,
  MOCK_HISTORY,
  MOCK_HOMEPAGE_STATS,
  MOCK_HOURLY,
  MOCK_WEEKLY,
} from "@/lib/board/mock";
import type {
  ClassDistributionRow,
  CountryCount,
  HallRecord,
  HistoryPoint,
  HomepageStats,
  HourlyPoint,
  LeaderboardRow,
  WeeklyPoint,
} from "@/lib/board/types";
import { resolveWorkflowMode, type WorkflowMode } from "@/lib/board/workflow-mode";
import {
  boardSelectionArgs,
  canUseDbSelection,
  isBoardEligible,
  resolvedModeForSnapshot,
  selectLegacy,
} from "@/lib/board/selection";
import { assembleLeaderboard } from "@/lib/board/assemble";
export type { LeaderboardRowWithPlatforms } from "@/lib/board/assemble";
import {
  type BoardParams,
  type DbMetricSnapshot,
  type DbOperator,
  type HistoryParams,
  applySnapshotRollups,
  asDb,
  mapOperator,
  mapSnapshot,
  num,
  operatorTotalCollapse,
  pendingSnapshot,
  telemetryFromSnapshot,
  toSignalClass,
  ZERO_TELEMETRY,
} from "@/lib/board/mappers";
import { fallbackRows, filterMockBoard, sortValue } from "@/lib/board/fallback";
import { memoize } from "@/lib/board/memo";
import { snapshotThroughput } from "@/lib/board/throughput";
import {
  latestIntegrityPerWindow,
  parseIntegrityBlock,
  type IntegrityEntry,
} from "@/lib/integrity/model";
import { recordValue } from "@/lib/analytics/record-value";
import { computeCascadeMetrics } from "@/lib/analytics/cascade";

// ───────────────────────────────────────────────────────────────────────────
// Bounded-query helpers (2026-07-02 — the (d) sweep).
// PostgREST caps a select at 1000 rows by default; unbounded selects silently
// truncate with NO error. These helpers paginate + fail-loud so a growing
// table can't quietly corrupt rankings/aggregates.
// ───────────────────────────────────────────────────────────────────────────

/** PostgREST's default per-request row cap. Pagination chunks at this size. */
const POSTGREST_PAGE_SIZE = 1000;

/** Hard ceiling for whole-table scans — if we hit this, something is wrong
 *  (the table grew beyond a safe bound). Logs a warning; does NOT silently
 *  continue. 50K rows = ~150 operators × ~365 days of daily snapshots, well
 *  beyond current scale (~21 operators). */
const TABLE_SCAN_CEILING = 50_000;

/** Log a truncation warning (fail-loud, not cap-and-continue). */
function warnTruncation(table: string, hit: number, ceiling: number) {
  console.warn(
    `[queries] ${table} scan hit ${hit} rows (ceiling ${ceiling}) — ` +
      `possible silent truncation. Investigate the table size.`,
  );
}

/**
 * Paginate through ALL rows of a table that would otherwise be capped at 1000
 * by PostgREST. Fetches in `.range(from, to)` chunks until a page returns fewer
 * than PAGE_SIZE rows (the last page) or the ceiling is hit (fail-loud).
 *
 * The `buildQuery` fn receives the supabase client and should return a SELECT
 * query builder (NOT awaited) — the helper applies `.range()` + awaits.
 */
export async function fetchAllPaginated<T>(
  sb: SupabaseClient,
  buildQuery: (sb: SupabaseClient) => any,
  table: string,
): Promise<T[]> {
  const all: T[] = [];
  let from = 0;
  while (from < TABLE_SCAN_CEILING) {
    const to = from + POSTGREST_PAGE_SIZE - 1;
    const { data, error } = await buildQuery(sb).range(from, to);
    if (error) throw error;
    const page = (data ?? []) as T[];
    all.push(...page);
    if (page.length < POSTGREST_PAGE_SIZE) return all; // last page
    from += POSTGREST_PAGE_SIZE;
  }
  // Hit the ceiling — fail-loud (don't silently continue).
  warnTruncation(table, all.length, TABLE_SCAN_CEILING);
  return all;
}

/** Safe per-operator limit — one operator's daily snapshots for ~3yr (with
 *  per-platform rows). Asserts if hit so we know when to raise it. */
const PER_OPERATOR_LIMIT = 1000;

/** Assert a per-operator query didn't silently truncate. */
function assertOperatorLimit(rows: unknown[], codename: string) {
  if (rows.length >= PER_OPERATOR_LIMIT) {
    warnTruncation(
      `metric_snapshots (operator ${codename})`,
      rows.length,
      PER_OPERATOR_LIMIT,
    );
  }
}

/**
 * computeClaimedRanks — the rank map for the claimed-operator board, computed
 * ONCE per corpus and shared by every profile render via memoize. The rank
 * basis matches /board/all exactly: claimed operators only, the all_time
 * operator-total collapse, sorted by Υ yield descending.
 *
 * Perf (2026-09-27): the earlier version scanned the WHOLE metric_snapshots
 * table (~2,700 rows, 3 paginated fetches) inside every cold profile render.
 * This version filters DB-side to claimed ops' snapshots only (~50 ops × their
 * window/platform rows ≈ 1 page) — the ranking set is identical because only
 * claimed ops are ranked anyway.
 */
async function computeClaimedRanks(
  sb: SupabaseClient,
): Promise<Map<string, { rank: number; percentile: number }>> {
  const out = new Map<string, { rank: number; percentile: number }>();
  try {
    const { data: claimedData } = await sb
      .from("operators_public")
      .select("operator_id")
      .eq("claimed", true)
      .limit(10_000);
    const claimedIds = (claimedData ?? []).map((r: { operator_id: string }) => r.operator_id);
    if (claimedIds.length === 0) return out;
    let latest: Map<string, DbMetricSnapshot> | DbMetricSnapshot[] | null = null;
    if (dbSelectionEnabled()) {
      // BOARD_DB_SELECTION=1: the database returns each claimed operator's
      // chosen all_time row (== operatorTotalCollapse(eligible, "all_time")).
      try {
        latest = await fetchAllPaginated<DbMetricSnapshot>(
          sb,
          (s) =>
            s
              .rpc("board_pick_snapshots", {
                p_level: "operator",
                p_prefer_window: "all_time",
                p_window_filter: false,
                p_max_age_days: null,
                p_operator_ids: claimedIds,
              })
              .select(SNAPSHOT_COLUMNS)
              .order("snapshot_date", { ascending: false })
              .order("metric_snapshot_id", { ascending: false }),
          "board_pick_snapshots (claimedRanks)",
        );
      } catch (error) {
        console.warn("computeClaimedRanks: DB selection failed, using legacy path:", error);
        latest = null;
      }
    }
    if (!latest) {
      const allSnaps = await fetchAllPaginated<DbMetricSnapshot>(
        sb,
        (s) =>
          s
            .from("metric_snapshots")
            .select(SNAPSHOT_COLUMNS)
            .in("operator_id", claimedIds)
            .order("snapshot_date", { ascending: false }),
        "metric_snapshots (claimedRanks)",
      );
      const eligible = (asDb<DbMetricSnapshot[]>(allSnaps) ?? []).filter(isBoardEligible);
      latest = operatorTotalCollapse(eligible, "all_time").byOperator;
    }
    const ranked = (Array.isArray(latest) ? latest : [...latest.values()])
      .map((s) => {
        const snap = mapSnapshot(s);
        const y =
          snap.cascade && !snap.cascade.nonCompounding
            ? snap.cascade.yield_
            : 0;
        return { operator_id: s.operator_id, yield_: y };
      })
      .sort((a, b) => b.yield_ - a.yield_);
    const total = ranked.length;
    ranked.forEach((r, i) =>
      out.set(r.operator_id, {
        rank: i + 1,
        percentile:
          total > 1
            ? Math.round(((total - (i + 1)) / (total - 1)) * 100 * 100) / 100
            : 100,
      }),
    );
    return out;
  } catch {
    return out;
  }
}

/**
 * claimedRankMap — memoized accessor over computeClaimedRanks. The "board:"
 * key prefix means revalidateTouchedWindows()'s memoInvalidatePrefix("board:")
 * busts it on every verified submission; the 300s TTL bounds staleness
 * otherwise. Concurrent cold renders share one in-flight scan (dedupe).
 */
function claimedRankMap(
  sb: SupabaseClient,
): Promise<Map<string, { rank: number; percentile: number }>> {
  return memoize("board:claimed-ranks", 300, () => computeClaimedRanks(sb));
}

/** Minimal shape of a `rank_history` row we read. */
interface DbRankHistory {
  operator_id: string;
  snapshot_date: string;
  global_rank: number | null;
  percentile: number | null;
}

/** All columns of metric_snapshots the mapper reads (single source for selects). */
export const SNAPSHOT_COLUMNS =
  "metric_snapshot_id, operator_id, snapshot_date, window_type, platform, source_submission_id, window_start, window_end, workflow_mode, workflow_evidence_url, workflow_mode_version, mode_assessed_at, compression_ratio, prompt_complexity, cross_thread, " +
  "session_depth, token_throughput, signa_rate, sdot_score, sdrm_score, signal_force, " +
  "drift_ratio, class_tier, movement_24h, movement_7d, " +
  "ruleset_version, " +
  "input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens, " +
  // account_age_days / total_messages live on the SNAPSHOT (written by ingest
  // on every submission); the operators rollup columns are unmaintained, so
  // the row builder backfills them from the chosen snapshot.
  "account_age_days, total_messages";

/** Escape LIKE metacharacters so URL-supplied codenames can't wildcard-match
 *  (e.g. `/user/%25` or a `_` segment resolving the first matching operator). */
const escapeLike = (s: string) => s.replace(/([%_\\])/g, "\\$1");

/**
 * All operators columns the mapper reads — these are exactly the columns the
 * `operators_public` view exposes (P5 fix, 0008). claim_contact / claim_payment_id
 * are deliberately ABSENT (the view withholds them); selecting them off the view
 * would error, and the public path must never read the PII email.
 */
export const OPERATOR_COLUMNS =
  "operator_id, codename, display_name, claimed, claimed_at, " +
  "current_supporter_tier, verification_status, primary_domain, " +
  "account_age_days, total_messages_lifetime, " +
  // Phase-0 identity fields (migration 0007, apply post-move — null-safe on old rows)
  "handle, avatar_url, bio, links, location, " +
  // Profile visibility (migration 0021) — gates which fields non-owners can see.
  "profile_visibility, " +
  // status — needed to detect retired operators (opt-out: show on board, no profile page)
  "status, profile_pixel_badge";

// (Circles feature dropped 2026-06-25 — fresh-slate rebuild later. The circles /
// circle_members / circle_metric_snapshots tables were removed from the DB; the
// query code is gone with them. See ICEBOX.md / AFTER_LAUNCH.md.)

// ───────────────────────────────────────────────────────────────────────────
// Facade functions.
// ───────────────────────────────────────────────────────────────────────────

/**
 * BOARD_DB_SELECTION=1 turns on the database-side row selection (egress fix,
 * 2026-11-14). Default OFF in code; needs migration 0059
 * (supabase/migrations/20261116102523_0059_board_selection.sql) in the target
 * database. Without the flag, or if an RPC fails, the legacy path runs.
 */
function dbSelectionEnabled(): boolean {
  return process.env.BOARD_DB_SELECTION === "1";
}

/** Rows per `.in()` request: 100 uuids ≈ 4 KB of URL, well under proxy limits. */
const IN_CHUNK = 100;

/** Run `fn` over `items` with at most `limit` in flight; results keep input order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Max concurrent `.in()` chunk requests. */
const IN_CONCURRENCY = 4;

function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Legacy path: pull EVERY metric_snapshots row, pick in JS. Unchanged logic. */
async function leaderboardLegacy(
  sb: SupabaseClient,
  params: BoardParams,
): Promise<LeaderboardRow[]> {
  // Live path: read latest metric_snapshots, join operators + rank_history.
  // We sort/filter/re-rank in JS so the live board is shape- and order-
  // identical to filterMockBoard (the schema-parity contract).
  // Paginated — PostgREST caps unbounded selects at 1000 rows (silent truncation).
  //
  // DB-side window filter (egress optimization 2026-07-31): when windowFilter
  // is true and a window is specified, push the window_type filter to PostgREST
  // so we only fetch rows for that window (e.g. 87 rows for 30d vs 2,413 total).
  // The JS-side filterToWindow is still applied for the recency/buffer check.
  const useDbWindowFilter = params.windowFilter && !!params.window;
  const allSnaps = await fetchAllPaginated<DbMetricSnapshot>(
    sb,
    (s) => {
      let q = s
        .from("metric_snapshots")
        .select(SNAPSHOT_COLUMNS)
        .order("snapshot_date", { ascending: false });
      if (useDbWindowFilter) {
        q = q.eq("window_type", params.window!);
      }
      return q;
    },
    "metric_snapshots (getLeaderboard)",
  );
  // DB empty/unreachable → honest empty. Mock fixtures are ONLY for the
  // unconfigured (!sb) demo path — a configured database must never show
  // fixture operators as live data.
  if (allSnaps.length === 0) return [];
  // Window narrowing, ghost-row guard (null/zero input or output tokens —
  // mirrors compute_board_ranks, migration 0028), the mode filter and the
  // collapse ladder (allSnapshots / operatorTotal / perPlatform / latest per
  // operator) all live in selectLegacy (lib/board/selection.ts). preferWindow
  // (2026-09-27) makes same-date ties deterministic.
  const { snapRows, platformsByOperator } = selectLegacy(allSnaps, params);
  // Honest empty: a connected DB whose requested window has zero rows returns an
  // empty board (NOT fabricated mock seeds). Mock is only for the !sb demo path.
  if (snapRows.length === 0) return [];

  const opIds = new Set(snapRows.map((s) => s.operator_id));
  const opData = await fetchAllPaginated<DbOperator>(
    sb,
    (s) => s.from("operators_public").select(OPERATOR_COLUMNS).order("operator_id"),
    "operators_public (getLeaderboard)",
  );
  const opById = new Map<string, DbOperator>(
    opData.filter((o) => opIds.has(o.operator_id)).map((o) => [o.operator_id, o]),
  );

  // Latest rank_history per operator for percentile (global_rank is recomputed
  // from the filtered view below, mirroring the mock re-ranking).
  const rankData = await fetchAllPaginated<DbRankHistory>(
    sb,
    (s) =>
      s
        .from("rank_history")
        .select("operator_id, snapshot_date, global_rank, percentile")
        .order("snapshot_date", { ascending: false }),
    "rank_history (getLeaderboard)",
  );
  const pctById = new Map<string, number>();
  for (const r of rankData) {
    if (!pctById.has(r.operator_id))
      pctById.set(r.operator_id, num(r.percentile));
  }
  return assembleLeaderboard(snapRows, platformsByOperator, opById, pctById, params);
}

/**
 * DB-selection path (BOARD_DB_SELECTION=1): the database returns only the rows
 * the page keeps (board_pick_snapshots), the platform sets
 * (board_operator_platforms) and the latest rank per operator
 * (rank_history_latest). Same rule as selectLegacy — proven by
 * __tests__/board/board-selection-parity.test.ts and
 * scripts/verify-board-selection.mjs. Requires migration 0059.
 */
async function leaderboardFromDb(
  sb: SupabaseClient,
  params: BoardParams,
): Promise<LeaderboardRow[]> {
  const args = boardSelectionArgs(params);
  // claimedOnly: the claimed operators are a small, known set. Fetch them first
  // (full operator rows — they are needed anyway) and restrict the snapshot
  // selection to them; the unclaimed ~1,600 operators never leave the database.
  let claimedOps: DbOperator[] | null = null;
  let restrictIds: string[] | null = null;
  if (params.claimedOnly) {
    claimedOps = await fetchAllPaginated<DbOperator>(
      sb,
      (s) =>
        s.from("operators_public").select(OPERATOR_COLUMNS).eq("claimed", true).order("operator_id"),
      "operators_public claimed (getLeaderboard)",
    );
    if (claimedOps.length === 0) return [];
    restrictIds = claimedOps.map((o) => o.operator_id);
  }
  const rpcArgs = { ...args, p_operator_ids: restrictIds };
  const snapRows = await fetchAllPaginated<DbMetricSnapshot>(
    sb,
    (s) =>
      s
        .rpc("board_pick_snapshots", rpcArgs)
        .select(SNAPSHOT_COLUMNS)
        .order("snapshot_date", { ascending: false })
        .order("metric_snapshot_id", { ascending: false }),
    "board_pick_snapshots (getLeaderboard)",
  );
  if (snapRows.length === 0) return [];

  let platformsByOperator: Map<string, string[]> | null = null;
  if (params.operatorTotal) {
    const { p_level: _level, ...platArgs } = rpcArgs;
    void _level;
    const platRows = await fetchAllPaginated<{ operator_id: string; platforms: string[] }>(
      sb,
      (s) => s.rpc("board_operator_platforms", platArgs).order("operator_id"),
      "board_operator_platforms (getLeaderboard)",
    );
    platformsByOperator = new Map(platRows.map((r) => [r.operator_id, r.platforms]));
  }

  const opIds = [...new Set(snapRows.map((s) => s.operator_id))];
  let opById: Map<string, DbOperator>;
  if (claimedOps) {
    opById = new Map(claimedOps.map((o) => [o.operator_id, o]));
  } else {
    const pages = await mapLimit(
      chunked(opIds, IN_CHUNK), IN_CONCURRENCY,
      async (ids) => {
        const { data, error } = await sb
          .from("operators_public")
          .select(OPERATOR_COLUMNS)
          .in("operator_id", ids);
        if (error) throw error;
        return (data ?? []) as unknown as DbOperator[];
      },
    );
    opById = new Map(pages.flat().map((o) => [o.operator_id, o]));
  }

  // claimedOnly recomputes percentile over the displayed set, so rank_history
  // is only read when it will actually be used.
  const pctById = new Map<string, number>();
  if (!params.claimedOnly) {
    const pages = await mapLimit(
      chunked(opIds, IN_CHUNK), IN_CONCURRENCY,
      async (ids) => {
        const { data, error } = await sb
          .from("rank_history_latest")
          .select("operator_id, snapshot_date, global_rank, percentile")
          .in("operator_id", ids);
        if (error) throw error;
        return (data ?? []) as unknown as DbRankHistory[];
      },
    );
    for (const r of pages.flat()) pctById.set(r.operator_id, num(r.percentile));
  }
  return assembleLeaderboard(snapRows, platformsByOperator, opById, pctById, params);
}

/**
 * Live-board read that THROWS when the database cannot be read (402 egress
 * block, outage, timeout). Not-configured / no-rows still resolve normally.
 * The shared cache wraps this so a failure is never cached (a thrown value is
 * not stored by unstable_cache).
 */
export async function fetchLeaderboardOrThrow(
  params: BoardParams = {},
): Promise<LeaderboardRow[]> {
  const sb = getSupabaseServer();
  if (!sb) {
    if (params.strictLive) throw new Error("Live leaderboard is not configured");
    if (params.mode) return [];
    return filterMockBoard(params);
  }
  if (dbSelectionEnabled() && canUseDbSelection(params)) {
    try {
      return await leaderboardFromDb(sb, params);
    } catch (error) {
      // Missing function (migration 0059 not applied), schema-cache lag or a
      // bad shape must not blank the board: warn and use the legacy path.
      console.warn("getLeaderboard: DB selection failed, using legacy path:", error);
    }
  }
  return leaderboardLegacy(sb, params);
}

/** Leaderboard rows plus whether the live read was unavailable. */
export interface LeaderboardResult {
  rows: LeaderboardRow[];
  /** True when the live database could not be read (so `rows` is empty because
   *  of an outage, not because the window is genuinely empty). Added
   *  2026-11-14 for the Supabase egress block. */
  unavailable: boolean;
}

export async function getLeaderboardResult(
  params: BoardParams = {},
): Promise<LeaderboardResult> {
  try {
    return { rows: await fetchLeaderboardOrThrow(params), unavailable: false };
  } catch (error) {
    if (params.strictLive) throw error;
    // A live read that failed is "unavailable", not "demo" — an empty board
    // beats fixture rows presented as live.
    console.warn("getLeaderboard failed:", error);
    return { rows: [], unavailable: true };
  }
}

/** Global / filtered leaderboard. Rows only; use getLeaderboardResult to tell an
 *  outage from a genuinely empty window. */
export async function getLeaderboard(
  params: BoardParams = {},
): Promise<LeaderboardRow[]> {
  return (await getLeaderboardResult(params)).rows;
}

/**
 * Check whether an operator is retired (opt-out). Used by the profile page to
 * redirect retired operators to the leaderboard instead of rendering a profile
 * or 404. Retired operators stay on the board with their tokens but have no
 * profile page.
 */
export async function isOperatorRetired(codename: string): Promise<boolean> {
  const sb = getSupabaseServer();
  if (!sb) return false;
  try {
    const { data, error } = await sb
      .from("operators_public")
      .select("status")
      .ilike("codename", escapeLike(codename))
      .limit(1)
      .maybeSingle();
    if (error) return false;
    return (data as { status: string | null } | null)?.status === "retired";
  } catch {
    return false;
  }
}

/** Single operator by codename (identity + latest snapshot + rank). */
export async function getOperator(
  codename: string,
  strictLive = false,
): Promise<LeaderboardRow | null> {
  const sb = getSupabaseServer();
  const fromMock = () =>
    fallbackRows().find(
      (r) => r.operator.codename.toLowerCase() === codename.toLowerCase(),
    ) ?? null;
  if (!sb) {
    if (strictLive) throw new Error("Live operator source is not configured");
    return fromMock();
  }
  try {
    // Identity by codename (case-insensitive), then latest snapshot + rank.
    const { data: opData, error: opError } = await sb
      .from("operators_public")
      .select(OPERATOR_COLUMNS)
      .ilike("codename", escapeLike(codename))
      .limit(1)
      .maybeSingle();
    if (opError) throw opError;
    const op = asDb<DbOperator | null>(opData);
    // Live path: a real not-found is null — never a fixture row. fromMock()
    // exists for the unconfigured !sb demo path only; fixture codenames
    // (e.g. TransVaultOrigin) collide with real operators, so a live miss
    // must not fabricate an identity.
    if (!op) return null;
    // Retired operators (opt-out): no profile page. They stay on the leaderboard
    // with their tokens but are not clickable — getOperator returns null so the
    // profile route redirects to /leaderboard instead of rendering a profile.
    if (op.status === "retired") return null;

    // BOARD redesign (2026-06-27): the profile headline (rank / class / cascade) must
    // agree with the board's operator-TOTAL row, so we pick the operator's total the
    // SAME way the board does — prefer their `platform='multi'` snapshot (which already
    // SUMS every platform), falling back to their latest single-platform snapshot. We
    // read all of the operator's snapshots (date-desc) and run operatorTotalCollapse,
    // rather than a blind .limit(1) that could land on a single-platform row and
    // disagree with the board. (The per-platform×window Submissions grid is a separate
    // query — getOperatorSubmissions — and is untouched.)
    const { data: snapData, error: snapError } = await sb
      .from("metric_snapshots")
      .select(SNAPSHOT_COLUMNS)
      .eq("operator_id", op.operator_id)
      .order("snapshot_date", { ascending: false })
      .limit(PER_OPERATOR_LIMIT);
    if (snapError) throw snapError;
    const allOpSnaps = asDb<DbMetricSnapshot[] | null>(snapData) ?? [];
    assertOperatorLimit(allOpSnaps, op.codename);
    const eligibleSnaps = allOpSnaps.filter(isBoardEligible);
    const snap =
      operatorTotalCollapse(eligibleSnaps, "all_time").byOperator.get(
        op.operator_id,
      ) ?? operatorTotalCollapse(allOpSnaps, "all_time").byOperator.get(op.operator_id) ?? null;
    if (!snap) {
      // Operator EXISTS but has no cascade data yet (freshly-claimed account, no
      // verified submission). Render an identity-only PENDING profile — never a 404.
      return {
        operator: mapOperator(op),
        snapshot: pendingSnapshot(),
        global_rank: 0,
        percentile: 0,
        telemetry: ZERO_TELEMETRY,
        pending: true,
      };
    }

    const { data: rankData } = await sb
      .from("rank_history")
      .select("operator_id, snapshot_date, global_rank, percentile")
      .eq("operator_id", op.operator_id)
      .order("snapshot_date", { ascending: false })
      .limit(1)
      .maybeSingle();
    const rank = asDb<DbRankHistory | null>(rankData);

    // Rank basis fix (2026-09-27): the displayed rank must equal the operator's
    // position on /board/all — i.e. position among CLAIMED operators by all-time
    // yield. rank_history (nightly backfill_rank_history) ranks a different
    // population (every op with a 30d snapshot) on a different window, so it
    // disagreed with the board (#11 profile vs #105-on-corpus-basis board).
    // The claimed rank map is computed once per corpus (memoized 300s, busted
    // on submit) and shared by every profile render — fresh AND cheap.
    // rank_history remains the fallback for operators the claimed board can't
    // place (no yieldable snapshot, or unclaimed).
    let globalRank = 0;
    let percentile = 0;
    const claimedRanks = await claimedRankMap(sb);
    const recomputed = claimedRanks.get(op.operator_id);
    if (recomputed) {
      globalRank = recomputed.rank;
      percentile = recomputed.percentile;
    } else if (!op.claimed) {
      globalRank = num(rank?.global_rank);
      percentile = num(rank?.percentile);
    }

    return {
      operator: applySnapshotRollups(mapOperator(op), snap),
      snapshot: mapSnapshot(snap),
      source_submission_id: snap.source_submission_id ?? null,
      window_start: snap.window_start ?? null,
      window_end: snap.window_end ?? null,
      workflow_mode: resolvedModeForSnapshot(snap),
      workflow_evidence_url: snap.workflow_evidence_url ?? null,
      workflow_mode_version: snap.workflow_mode_version ??
        (resolvedModeForSnapshot(snap) === "hitl" ? "hcm-v1" : null),
      mode_assessed_at: snap.mode_assessed_at ?? null,
      global_rank: globalRank,
      percentile,
      telemetry: telemetryFromSnapshot(snap),
    };
  } catch (error) {
    if (strictLive) throw error;
    // Live read failure → unavailable (null → 404), never fixture identity.
    console.warn(`getOperator(${codename}) failed:`, error);
    return null;
  }
}

/** Row shape for the sitemap indexing contract — the operator fields the
 *  shared SEO indexing policy (lib/seo/indexing-policy.ts) needs, plus whether
 *  the operator has at least one metric snapshot. */
export interface IndexableOperatorRow {
  codename: string;
  claimed: boolean;
  status: string | null;
  profile_visibility: string | null;
  has_metric_snapshot: boolean;
}

/**
 * getIndexableOperatorRows — the operator population for sitemap.xml.
 *
 * Two bounded queries: the claimed operators (small — the live board's
 * population), then an operator_id-only scan of their metric_snapshots for
 * existence. Deliberately NOT getLeaderboard: that path scans the whole
 * metric_snapshots table AND applies the ghost-row filter (drops rows with
 * null/zero input/output tokens), while the profile page's eligibility signal
 * is `!row.pending` — "has any snapshot at all". has_metric_snapshot here
 * matches pending exactly, so sitemap inclusion and profile robots can never
 * diverge on the snapshot clause.
 *
 * Fallback contract matches the rest of the facade: no creds / query error →
 * [] (sitemap stays valid, just static), strictLive → throw.
 */
export async function getIndexableOperatorRows(
  strictLive = false,
): Promise<IndexableOperatorRow[]> {
  const sb = getSupabaseServer();
  if (!sb) {
    if (strictLive) throw new Error("Live operator source is not configured");
    return [];
  }
  try {
    const { data, error } = await sb
      .from("operators_public")
      .select("operator_id, codename, claimed, status, profile_visibility")
      .eq("claimed", true)
      .limit(10_000);
    if (error) throw error;
    const ops =
      asDb<
        {
          operator_id: string;
          codename: string;
          claimed: boolean | null;
          status: string | null;
          profile_visibility: string | null;
        }[]
      >(data) ?? [];
    if (ops.length === 0) return [];

    const ids = ops.map((o) => o.operator_id);
    // PostgREST serializes .in() into the request URL — the getLeaderboard path
    // documents that 1600+ UUIDs exceed the length limit and error out. That
    // failure is caught below → [] → the sitemap would silently drop every
    // operator URL, so chunk well under the threshold as the population grows.
    const hasSnap = new Set<string>();
    for (let i = 0; i < ids.length; i += 200) {
      const snapRows = await fetchAllPaginated<{ operator_id: string }>(
        sb,
        (s) =>
          s
            .from("metric_snapshots")
            .select("operator_id")
            .in("operator_id", ids.slice(i, i + 200)),
        "metric_snapshots (indexableOperators)",
      );
      for (const r of snapRows) hasSnap.add(r.operator_id);
    }

    return ops.map((o) => ({
      codename: o.codename,
      claimed: o.claimed === true,
      status: o.status ?? null,
      profile_visibility: o.profile_visibility ?? null,
      has_metric_snapshot: hasSnap.has(o.operator_id),
    }));
  } catch (error) {
    if (strictLive) throw error;
    return [];
  }
}

/** One operator submission cell: a (platform, window) point with its score. */
export interface OperatorSubmission {
  platformAttributed?: boolean;
  /** Lowercase platform ('claude'/'codex'/'multi'/…). */
  platform: string;
  /** Window bucket ('7d'/'30d'/'90d'/'all_time'/'today'). */
  window: string;
  /** Snapshot date 'YYYY-MM-DD' (most recent for this platform×window). */
  snapshotDate: string | null;
  classTier: SignalClass;
  /** Υ Yield (null when non-compounding — no cache pillar). */
  yield_: number | null;
  signaRate: number | null;
  totalTokens: number | null;
}

/** Map one DB snapshot → a submission cell. */
function toSubmission(
  snap: DbMetricSnapshot,
  primaryDomain: string | null,
): OperatorSubmission {
  const s = mapSnapshot(snap);
  const t = telemetryFromSnapshot(snap);
  const c = s.cascade;
  return {
    platform: (snap.platform ?? primaryDomain ?? "other").toLowerCase(),
    platformAttributed: Boolean(snap.platform && snap.platform !== "multi" && snap.platform !== "other"),
    window: snap.window_type ?? "all_time",
    snapshotDate: snap.snapshot_date ?? null,
    classTier: s.class_tier,
    yield_: c && !c.nonCompounding ? c.yield_ : null,
    signaRate: snap.signa_rate ?? null,
    totalTokens: t
      ? t.fresh_input + t.output + t.cache_create + t.cache_read
      : null,
  };
}

/**
 * All of an operator's submissions, one per (platform, window) — the data behind the
 * profile Submissions grid (FIX I3 / owner 2026-06-26: "show all their submissions —
 * claude/codex/multi × 7/30/90/all"). Latest snapshot per (platform, window) wins
 * (rows arrive date-desc → first seen). Empty when the operator has no verified
 * submission yet. Per-platform cells populate as FIX H multi-platform submissions land.
 */
export async function getOperatorSubmissions(
  codename: string,
): Promise<OperatorSubmission[]> {
  const sb = getSupabaseServer();
  const dedupe = (rows: OperatorSubmission[]): OperatorSubmission[] => {
    const seen = new Map<string, OperatorSubmission>();
    for (const r of rows) {
      const k = `${r.platform}|${r.window}`;
      if (!seen.has(k)) seen.set(k, r);
    }
    return [...seen.values()];
  };
  // Degraded/mock path: the single fallback row → one submission cell.
  if (!sb) {
    const r = fallbackRows().find(
      (x) => x.operator.codename.toLowerCase() === codename.toLowerCase(),
    );
    if (!r || r.pending) return [];
    const t = r.telemetry;
    const c = r.snapshot.cascade;
    return [
      {
        platform: (
          r.platform ??
          r.operator.primary_domain ??
          "other"
        ).toLowerCase(),
        window: r.window_type ?? "all_time",
        snapshotDate: r.snapshot_date ?? null,
        classTier: r.snapshot.class_tier,
        yield_: c && !c.nonCompounding ? c.yield_ : null,
        signaRate: r.snapshot.signa_rate ?? null,
        totalTokens: t
          ? t.fresh_input + t.output + t.cache_create + t.cache_read
          : null,
      },
    ];
  }
  try {
    const { data: opData, error: opError } = await sb
      .from("operators_public")
      .select("operator_id, primary_domain, claimed, status, profile_visibility")
      .ilike("codename", escapeLike(codename))
      .limit(1)
      .maybeSingle();
    if (opError) throw opError;
    const op = asDb<{
      operator_id: string;
      primary_domain: string | null;
      claimed: boolean | null;
      status: string | null;
      profile_visibility: string | null;
    } | null>(opData);
    // Same public-visibility contract as getOperatorSnapshotRecords and the
    // snapshot-history API: unclaimed, retired, or private operators expose
    // no submission data on the profile.
    if (
      !op ||
      !op.claimed ||
      op.status === "retired" ||
      op.profile_visibility === "private"
    ) {
      return [];
    }
    const { data: snapData, error: snapError } = await sb
      .from("metric_snapshots")
      .select(SNAPSHOT_COLUMNS)
      .eq("operator_id", op.operator_id)
      .order("snapshot_date", { ascending: false })
      .limit(PER_OPERATOR_LIMIT);
    if (snapError) throw snapError;
    const snaps = asDb<DbMetricSnapshot[] | null>(snapData) ?? [];
    assertOperatorLimit(snaps, codename);
    return dedupe(snaps.map((s) => toSubmission(s, op.primary_domain)));
  } catch {
    return [];
  }
}

/** Score history for one operator. */
export async function getOperatorHistory(
  codename: string,
  params: HistoryParams = {},
): Promise<HistoryPoint[]> {
  const sb = getSupabaseServer();
  const fromMock = () => {
    const points = MOCK_HISTORY[codename] ?? [];
    return params.limit && params.limit > 0
      ? points.slice(-params.limit)
      : points;
  };
  if (!sb) return fromMock();
  try {
    // Resolve the operator id from the codename first.
    const { data: opData, error: opError } = await sb
      .from("operators_public")
      .select("operator_id, claimed, status, profile_visibility")
      .ilike("codename", escapeLike(codename))
      .limit(1)
      .maybeSingle();
    if (opError) throw opError;
    const op = asDb<{
      operator_id: string;
      claimed: boolean | null;
      status: string | null;
      profile_visibility: string | null;
    } | null>(opData);
    // Same public-visibility contract as getOperatorSubmissions /
    // getOperatorSnapshotRecords and the snapshot-history API: unclaimed,
    // retired, or private operators expose no submission data. And on the
    // live path an empty read returns empty — never MOCK_HISTORY fixtures
    // rendered against a real codename (MOCK_HISTORY keys collide with
    // live operators, e.g. TransVaultOrigin).
    if (
      !op ||
      !op.claimed ||
      op.status === "retired" ||
      op.profile_visibility === "private"
    ) {
      return [];
    }

    // Per-snapshot scores + token pillars (for Υ Yield), oldest → newest.
    const { data: snapData, error: snapError } = await sb
      .from("metric_snapshots")
      .select(
        "snapshot_date, signa_rate, class_tier, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens",
      )
      .eq("operator_id", op.operator_id)
      .order("snapshot_date", { ascending: true })
      .limit(PER_OPERATOR_LIMIT);
    if (snapError) throw snapError;
    const snaps =
      asDb<Array<{
        snapshot_date: string;
        signa_rate: number | null;
        class_tier: string | null;
        input_tokens: number | null;
        output_tokens: number | null;
        cache_read_tokens: number | null;
        cache_creation_tokens: number | null;
      }> | null>(snapData) ?? [];
    if (snaps.length === 0) return [];
    assertOperatorLimit(snaps, codename);

    // Per-date global_rank from rank_history (keyed by date).
    const { data: rankData } = await sb
      .from("rank_history")
      .select("snapshot_date, global_rank")
      .eq("operator_id", op.operator_id)
      .limit(PER_OPERATOR_LIMIT);
    const rankByDate = new Map<string, number>();
    if (rankData && (rankData as unknown[]).length >= PER_OPERATOR_LIMIT) {
      warnTruncation(
        `rank_history (operator ${codename})`,
        (rankData as unknown[]).length,
        PER_OPERATOR_LIMIT,
      );
    }
    for (const r of (rankData as Array<{
      snapshot_date: string;
      global_rank: number | null;
    }>) ?? []) {
      rankByDate.set(r.snapshot_date, num(r.global_rank));
    }

    const points: HistoryPoint[] = snaps.map((s) => {
      const input = num(s.input_tokens);
      const output = num(s.output_tokens);
      const cacheRead = num(s.cache_read_tokens);
      // Υ Yield = (cache_read × output) / input² — guard against div-by-zero.
      const yield_ = input > 0 ? (cacheRead * output) / (input * input) : 0;
      return {
        date: s.snapshot_date,
        signa_rate: num(s.signa_rate),
        yield_,
        global_rank: rankByDate.get(s.snapshot_date) ?? 0,
        class_tier: toSignalClass(s.class_tier),
        input_tokens: input,
        output_tokens: output,
        cache_read_tokens: cacheRead,
        cache_creation_tokens: num(s.cache_creation_tokens),
      };
    });
    return params.limit && params.limit > 0
      ? points.slice(-params.limit)
      : points;
  } catch (error) {
    // A live read that fails is "unavailable", not "mock" — fixture data
    // must never render on a real operator's profile.
    console.warn(`getOperatorHistory(${codename}) failed:`, error);
    return [];
  }
}

/** Per-metric leaderboard (sorted by a single metric column). */
export async function getMetricLeaders(
  metric: string,
  params: BoardParams = {},
): Promise<LeaderboardRow[]> {
  return getLeaderboard({ ...params, sort: metric });
}

/** Resolve a codename only when the operator's profile is public — the
 *  operators_public redaction contract applied to FK targets that joins
 *  through the base `operators` table would otherwise expose. */
async function publicOperatorCodename(
  sb: SupabaseClient,
  operatorId: string | null,
): Promise<string> {
  if (!operatorId) return "";
  try {
    const { data } = await sb
      .from("operators_public")
      .select("codename")
      .eq("operator_id", operatorId)
      .eq("profile_visibility", "public")
      .maybeSingle();
    return (data as { codename: string | null } | null)?.codename ?? "";
  } catch {
    return "";
  }
}

/** Hall of Signal records. */
export async function getHallOfSignal(
  params: BoardParams = {},
): Promise<HallRecord[]> {
  const sb = getSupabaseServer();
  if (!sb) return MOCK_HALL;
  try {
    void params;
    // Hall records derive from badge awards, newest first. Operator identity
    // comes from operators_public: the base operators table is not readable
    // by the public role, and the view applies the visibility redaction.
    const { data, error } = await sb
      .from("operator_badges")
      .select(
        "awarded_at, source_note, operator_id, badges:badge_id ( badge_name )",
      )
      .order("awarded_at", { ascending: false });
    if (error) throw error;

    type HallJoin = {
      awarded_at: string | null;
      source_note: string | null;
      operator_id: string | null;
      badges: { badge_name: string | null } | null;
    };
    const rows = (data as unknown as HallJoin[] | null) ?? [];
    // Live path: an empty awards table is an empty Hall, not fixture records.
    if (rows.length === 0) return [];

    // Only public profiles are named; fail closed on lookup error.
    const joinedIds = [
      ...new Set(
        rows.map((r) => r.operator_id).filter((id): id is string => !!id),
      ),
    ];
    type PublicOp = {
      operator_id: string;
      codename: string | null;
      display_name: string | null;
    };
    const publicOps = new Map<string, PublicOp>();
    const { data: pub, error: pubError } = await sb
      .from("operators_public")
      .select("operator_id, codename, display_name")
      .eq("profile_visibility", "public")
      .in("operator_id", joinedIds);
    if (pubError) {
      console.warn("getHallOfSignal public lookup failed:", pubError);
    } else {
      for (const op of (pub ?? []) as PublicOp[]) publicOps.set(op.operator_id, op);
    }
    const publicOp = (r: HallJoin) =>
      r.operator_id ? publicOps.get(r.operator_id) : undefined;
    const operatorName = (r: HallJoin) => {
      const op = publicOp(r);
      return op ? op.display_name || op.codename || "unknown" : "unknown";
    };

    const records: HallRecord[] = rows.map((r) => {
      // source_note may carry an explicit RW.xx reward id; otherwise fall back to
      // the Hall-of-Signal reserved reward (RW.15 / BG.16) from the canon catalog.
      const note = r.source_note ?? "";
      const rwMatch = note.match(/RW\.\d+/);
      const rewardId = rwMatch && REWARDS[rwMatch[0]] ? rwMatch[0] : "RW.15";
      return {
        reward_id: rewardId,
        title:
          r.badges?.badge_name ?? REWARDS[rewardId]?.reward ?? "Hall of Signal",
        operator_codename: operatorName(r),
        codename: publicOp(r)?.codename || undefined,
        value: note || (r.badges?.badge_name ?? ""),
        date: (r.awarded_at ?? "").slice(0, 10),
        isPlaceholder: false,
      };
    });
    return records;
  } catch (error) {
    console.warn("getHallOfSignal failed:", error);
    return [];
  }
}

/** Homepage aggregate stats. */
const UNAVAILABLE_HOMEPAGE_STATS: HomepageStats = {
  total_operators: 0,
  total_snapshots: 0,
  total_tokens_scored: 0,
  transmitter_count: 0,
  top_operator_codename: "",
  top_signa_rate: 0,
  top_yield: 0,
  median_yield: 0,
  active_last_hour: 0,
  comparisons_ran: 0,
  isPlaceholder: true,
};

export async function getHomepageStats(): Promise<HomepageStats> {
  const sb = getSupabaseServer();
  if (!sb) return MOCK_HOMEPAGE_STATS;
  try {
    // Singleton aggregate block (system_stats.id is pinned TRUE); the top
    // operator's codename resolves via operators_public (visibility-gated).
    const { data, error } = await sb
      .from("system_stats")
      .select(
        "total_operators, total_snapshots, total_tokens_scored, transmitter_count, " +
          "top_signa_rate, top_yield, top_operator_id",
      )
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    const s = data as {
      total_operators: number | null;
      total_snapshots: number | null;
      total_tokens_scored: number | null;
      transmitter_count: number | null;
      top_signa_rate: number | null;
      top_yield: number | null;
      top_operator_id: string | null;
    } | null;
    // No aggregate row → unavailable, not fixture totals. Zeros are the
    // honest state; isPlaceholder flags the surface for consumers that
    // distinguish it (the only MOCK_HOMEPAGE_STATS fields invented before
    // were real-looking totals and a fixture top-operator codename).
    if (!s) return UNAVAILABLE_HOMEPAGE_STATS;

    // Two extra, independently-defensive reads so a missing column/table (e.g. before
    // migration 0021 lands) degrades to 0 rather than collapsing the whole block to
    // MOCK. Both are daily-stale under the homepage ISR — fine for the fogged strip.
    let active_last_hour = 0;
    try {
      // last_seen is not readable by anon; this returns a count and no rows.
      const svc = getSupabaseService();
      if (svc) {
        const { count } = await svc
          .from("operators")
          .select("operator_id", { count: "exact", head: true })
          .gte("last_seen", new Date(Date.now() - 3_600_000).toISOString());
        active_last_hour = count ?? 0;
      }
    } catch {
      /* leave 0 */
    }

    let comparisons_ran = 0;
    try {
      const { data: c } = await sb
        .from("site_counters")
        .select("value")
        .eq("key", "comparisons_ran")
        .maybeSingle();
      comparisons_ran = num((c as { value: number | null } | null)?.value);
    } catch {
      /* site_counters may not exist yet — leave 0 */
    }

    // Median Yield from live submissions (same query as /api/v1/stats).
    // Only yieldable rows (input > 0 AND output > 0) are included.
    let median_yield = 0;
    try {
      // Paginated: one unbounded select stops at 1000 rows, in no set order.
      const snapData = await fetchAllPaginated<
        Pick<DbMetricSnapshot, "input_tokens" | "output_tokens" | "cache_creation_tokens" | "cache_read_tokens">
      >(
        sb,
        (s) =>
          s
            .from("metric_snapshots")
            .select("input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens")
            .eq("window_type", "all_time")
            .gt("input_tokens", 0)
            .gt("output_tokens", 0)
            .order("metric_snapshot_id"),
        "metric_snapshots",
      );
      if (snapData.length > 0) {
        const yields: number[] = [];
        for (const row of snapData) {
          const y = computeCascadeMetrics({
            input: num(row.input_tokens), output: num(row.output_tokens),
            cacheCreate: num(row.cache_creation_tokens), cacheRead: num(row.cache_read_tokens),
          }).yield_;
          if (Number.isFinite(y) && y > 0) yields.push(y);
        }
        if (yields.length > 0) {
          const sorted = yields.sort((a, b) => a - b);
          const mid = Math.floor(sorted.length / 2);
          median_yield = sorted.length % 2 === 0
            ? (sorted[mid - 1] + sorted[mid]) / 2
            : sorted[mid];
        }
      }
    } catch {
      /* median not critical — leave 0 */
    }

    return {
      total_operators: num(s.total_operators),
      total_snapshots: num(s.total_snapshots),
      total_tokens_scored: num(s.total_tokens_scored),
      transmitter_count: num(s.transmitter_count),
      // Never fabricate a top operator — empty when the FK doesn't resolve.
      top_operator_codename: await publicOperatorCodename(sb, s.top_operator_id),
      top_signa_rate: num(s.top_signa_rate),
      top_yield: num(s.top_yield),
      median_yield,
      active_last_hour,
      comparisons_ran,
      isPlaceholder: false,
    };
  } catch (error) {
    console.warn("getHomepageStats failed:", error);
    return UNAVAILABLE_HOMEPAGE_STATS;
  }
}

/**
 * Bump the public "comparisons ran" counter (site_counters via the atomic
 * increment_site_counter RPC). Fire-and-forget + fully defensive: safe to call
 * before migration 0021 lands — the RPC error is swallowed (it's a vanity stat).
 */
export async function bumpComparisonsRan(): Promise<void> {
  const sb = getSupabaseServer();
  if (!sb) return;
  try {
    await sb.rpc("increment_site_counter", { counter_key: "comparisons_ran" });
  } catch {
    /* RPC/table not present yet, or transient — ignore */
  }
}

const CANONICAL_CLASS_ORDER: SignalClass[] = [
  "ARCH+ I", "ARCH+ II", "ARCH+ III",
  "ARCH I", "ARCH II", "ARCH III",
  "POWER I", "POWER II", "POWER III",
  "BASE I", "BASE II", "BASE III",
  "SEEKER I", "SEEKER II", "SEEKER III",
  "REFINER I", "REFINER II", "REFINER III",
  "BEARER I", "BEARER II", "BEARER III",
  "IGNITER I", "IGNITER II", "IGNITER III",
];

const EMPTY_CLASS_DISTRIBUTION: ClassDistributionRow[] = CANONICAL_CLASS_ORDER.map((cls) => ({
  class_tier: cls,
  class_id: classToTierId(cls),
  count: 0,
}));

/** Class distribution across the active population. */
export async function getClassDistribution(): Promise<ClassDistributionRow[]> {
  const sb = getSupabaseServer();
  if (!sb) return MOCK_CLASS_DISTRIBUTION;
  try {
    // Count each operator once, by their latest snapshot's class_tier.
    // Paginated — PostgREST caps unbounded selects at 1000 rows (silent truncation).
    const rows = await fetchAllPaginated<{
      operator_id: string;
      snapshot_date: string;
      class_tier: string | null;
    }>(
      sb,
      (s) =>
        s
          .from("metric_snapshots")
          .select("operator_id, snapshot_date, class_tier")
          .order("snapshot_date", { ascending: false }),
      "metric_snapshots (getClassDistribution)",
    );
    // Empty table → the honest answer is "0 operators in every class" (the
    // mapped distribution below emits real zero counts), never fixtures.

    const seen = new Set<string>();
    const counts = new Map<SignalClass, number>();
    for (const r of rows) {
      if (seen.has(r.operator_id)) continue;
      seen.add(r.operator_id);
      const cls = toSignalClass(r.class_tier);
      counts.set(cls, (counts.get(cls) ?? 0) + 1);
    }

    return CANONICAL_CLASS_ORDER.map((cls) => ({
      class_tier: cls,
      class_id: classToTierId(cls),
      count: counts.get(cls) ?? 0,
    }));
  } catch (error) {
    console.warn("getClassDistribution failed:", error);
    return EMPTY_CLASS_DISTRIBUTION;
  }
}

// getCircles / getCircle removed 2026-06-25 (Circles feature dropped — fresh-slate
// rebuild later; the route was already archived 06-22). See ICEBOX.md.

/**
 * getOnlineHourly — 24h operators-online curve for the activity board.
 * TODO(ONLINE.LIVE): no per-hour online aggregation exists yet; returns mock.
 * (Real item — the "operators online" widgets; backlog, post-auth.)
 */
export async function getOnlineHourly(): Promise<HourlyPoint[]> {
  const sb = getSupabaseServer();
  if (!sb) return MOCK_HOURLY;
  return [];
}

/**
 * getOnlineWeekly — 7-day online band (daily max + avg) for the activity board.
 * TODO(ONLINE.LIVE): weekly aggregation is not in the schema yet; returns mock in demo mode.
 * (Real item — the "operators online" widgets; backlog, post-auth.)
 */
export async function getOnlineWeekly(): Promise<WeeklyPoint[]> {
  const sb = getSupabaseServer();
  if (!sb) return MOCK_WEEKLY;
  return [];
}

/**
 * getOnlineByCountry — live operators online by country (BlitzStars "Live").
 * TODO(ONLINE.LIVE): country geo-aggregation is not in the schema yet; returns mock in demo mode.
 * (Real item — the "operators online" widgets; backlog, post-auth.)
 */
export async function getOnlineByCountry(): Promise<CountryCount[]> {
  const sb = getSupabaseServer();
  if (!sb) return MOCK_COUNTRIES;
  return [];
}

/**
 * OperatorReport — the cascade report block from the MCP submission.
 * Computed locally in the MCP (mode detection + badges + health score),
 * submitted alongside the 4 token pillars, stored as-is in operator_reports.
 */
export interface OperatorReport {
  report: {
    current_mode: string;
    mode_confidence: number;
    mode_distribution: Record<string, number>;
    mode_weighted_yield: number;
    peak_yield: number;
    health_score: number;
    weekly_snapshots?: Array<{
      weekStart: string;
      pillars: {
        input: number;
        output: number;
        cacheCreate: number;
        cacheRead: number;
      };
      yield: number;
      mode: string;
      mode_confidence: number;
      dayCount: number;
    }>;
    badges: {
      earned_this_week: string[];
      in_progress: Array<{
        id: string;
        label: string;
        icon: string;
        progress: number;
        target: number;
        display: string;
      }>;
      collection: string[];
    };
  };
  report_visible: boolean;
  created_at: string;
}

/**
 * getOperatorReport — fetch the latest cascade report for an operator.
 * Returns null if no report exists (operator hasn't submitted with the new MCP yet).
 * The report_visible flag controls whether visitors can see the full Report tab.
 */
export async function getOperatorReport(
  operatorId: string,
): Promise<OperatorReport | null> {
  const sb = getSupabaseService();
  if (!sb) return null;
  try {
    const { data, error } = await sb
      .from("operator_reports")
      .select("report, report_visible, created_at")
      .eq("operator_id", operatorId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    const row = data as unknown as OperatorReport | null;
    // This read bypasses row security, so a hidden report's contents stop here.
    // Only the fact that one exists is passed on (the owner's tab needs it).
    if (row && row.report_visible !== true) {
      return { report_visible: false, created_at: row.created_at } as OperatorReport;
    }
    return row;
  } catch {
    return null;
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Operator records (reverse lookup: operator → records they hold).
// ───────────────────────────────────────────────────────────────────────────

/** A static curated Hall record held by an operator. */
export interface OperatorStaticRecord {
  reward_id: string;
  title: string;
  value: string;
  achieved_at: string;
  is_placeholder: boolean;
}

/** A dynamic metric record — the operator is #1/#2/#3 on a metric board. */
export interface OperatorDynamicRecord {
  metric: string;
  metric_name: string;
  rank: number;
  value: string;
  window: string;
}

/** The full records payload for an operator (reverse lookup). */
export interface OperatorRecordsResult {
  codename: string;
  static_records: OperatorStaticRecord[];
  dynamic_records: OperatorDynamicRecord[];
}

/** The 15 metric boards (9 cascade + 6 raw) — mirrors OperatorRecords.tsx. */
const RECORD_CASCADE_BOARDS = DISPLAY_METRICS.map((d) => ({
  canonId: d.id,
  sort: d.key,
  name: d.name,
}));
const RECORD_RAW_BOARDS = DISPLAY_RAW.map((d) => ({
  canonId: d.id,
  sort: d.key,
  name: d.name,
}));
const RECORD_ALL_BOARDS = [...RECORD_CASCADE_BOARDS, ...RECORD_RAW_BOARDS];

/**
 * getOperatorRecords — the reverse lookup from operator → records they hold.
 *
 * Combines:
 *  a. Static curated Hall records (getHallOfSignal filtered to this operator,
 *     checked against BOTH codename and display_name — the Hall may store either).
 *  b. Dynamic metric records — for each of the 15 metric boards (9 cascade + 6
 *     raw), check if this operator is #1, #2, or #3.
 *
 * Returns null when the codename is not found in the leaderboard (genuine 404).
 * Reads through the same facade functions the profile page uses, so it 200s on
 * seed data with Supabase unset and degrades gracefully on any DB failure.
 */
export async function getOperatorRecords(
  codename: string,
): Promise<OperatorRecordsResult | null> {
  // Resolve the operator first (404 if genuinely unknown). getOperator reads
  // through the cached facade and handles the mock-fallback path.
  const operator = await getOperator(codename);
  if (!operator) return null;

  // Static curated records from the Hall of Signal.
  const hallRecords = await getHallOfSignal();
  const names = new Set<string>([operator.operator.codename]);
  if (operator.operator.display_name)
    names.add(operator.operator.display_name);
  const staticRecords: OperatorStaticRecord[] = hallRecords
    .filter((r) => names.has(r.operator_codename))
    .map((r) => ({
      reward_id: r.reward_id,
      title: r.title,
      value: r.value,
      achieved_at: r.date,
      is_placeholder: r.isPlaceholder,
    }));

  // Dynamic metric records (top 3 on each board). Uses the same default board
  // the profile page fetches (getLeaderboard() with no params → full field).
  const boardRows = await getLeaderboard();
  const dynamicRecords: OperatorDynamicRecord[] = [];
  for (const board of RECORD_ALL_BOARDS) {
    const sorted = [...boardRows]
      .sort((a, z) => sortValue(z, board.sort) - sortValue(a, board.sort))
      .slice(0, 3);
    const rank = sorted.findIndex(
      (r) => r.operator.codename === operator.operator.codename,
    );
    if (rank === -1) continue; // not in top 3
    const row = sorted[rank];
    const value = recordValue(row, board.canonId);
    if (value === "—") continue; // non-compounding on a compounding metric
    dynamicRecords.push({
      metric: board.canonId,
      metric_name: board.name,
      rank: rank + 1,
      value,
      window: row.window_type ?? "all_time",
    });
  }
  dynamicRecords.sort((a, b) => a.rank - b.rank);

  return {
    codename: operator.operator.codename,
    static_records: staticRecords,
    dynamic_records: dynamicRecords,
  };
}

/** A single scored snapshot submission — the full per-snapshot record behind
 *  the profile Snapshot History table (dates, reporting window, platform,
 *  token pillars, derived metrics, verification/provenance). */
export interface SnapshotRecord {
  submissionId: string;
  snapshotHash?: string | null;
  submittedAt: string;
  platform: string;
  window: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  rulesetVersion: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreateTokens: number | null;
  cacheReadTokens: number | null;
  yield_: number | null;
  snr: number | null;
  velocity: number | null;
  leverage: number | null;
  tokensPerDay: number | null;
  workflowMode: WorkflowMode | null;
  workflowModeVersion: string | null;
  /** Agentic-only provenance (mirrors the public API contract): the linked
   *  workflow evidence and its assessment timestamp. Null otherwise. */
  workflowEvidenceUrl: string | null;
  modeAssessedAt: string | null;
}

/**
 * Per-submission snapshot records for one operator, newest first — the same
 * scored snapshot_submissions rows the public snapshot-history API serves.
 * Null pillars/metrics stay null so the UI can distinguish "no data" from 0.
 */
export async function getOperatorSnapshotRecords(
  codename: string,
): Promise<SnapshotRecord[]> {
  const sb = getSupabaseServer();
  if (!sb) return [];
  try {
    const { data: opData, error: opError } = await sb
      .from("operators_public")
      .select("operator_id, claimed, status, profile_visibility")
      .ilike("codename", escapeLike(codename))
      .limit(1)
      .maybeSingle();
    if (opError) throw opError;
    const op = asDb<{
      operator_id: string;
      claimed: boolean | null;
      status: string | null;
      profile_visibility: string | null;
    } | null>(opData);
    // Same public-visibility contract as the snapshot-history API: unclaimed,
    // retired, or private operators expose no submission records.
    if (
      !op ||
      !op.claimed ||
      op.status === "retired" ||
      op.profile_visibility === "private"
    ) {
      return [];
    }

    // anon has no access to snapshot_submissions; the visibility check above is the gate.
    const svc = getSupabaseService();
    if (!svc) return [];
    const { data, error } = await svc
      .from("snapshot_submissions")
      .select(
        "snapshot_hash, submission_id, submitted_at, window_type, window_start, window_end, platform, ruleset_version, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens, workflow_mode, workflow_evidence_url, workflow_mode_version, mode_assessed_at",
      )
      .eq("operator_id", op.operator_id)
      .eq("status", "scored")
      .order("submitted_at", { ascending: false })
      .order("submission_id", { ascending: false })
      .limit(PER_OPERATOR_LIMIT);
    if (error) throw error;
    const rows =
      asDb<Array<{
        submission_id: string;
        snapshot_hash: string | null;
        submitted_at: string | null;
        window_type: string | null;
        window_start: string | null;
        window_end: string | null;
        platform: string | null;
        ruleset_version: string | null;
        input_tokens: number | null;
        output_tokens: number | null;
        cache_creation_tokens: number | null;
        cache_read_tokens: number | null;
        workflow_mode: WorkflowMode | null;
        workflow_evidence_url: string | null;
        workflow_mode_version: string | null;
        mode_assessed_at: string | null;
      }> | null>(data) ?? [];
    assertOperatorLimit(rows, codename);

    return rows.map((s) => {
      const pillars = [
        s.input_tokens,
        s.output_tokens,
        s.cache_creation_tokens,
        s.cache_read_tokens,
      ];
      const complete = pillars.every(
        (n) => n != null && Number.isFinite(n) && n >= 0,
      );
      const cascade = complete
        ? computeCascadeMetrics({
            input: s.input_tokens!,
            output: s.output_tokens!,
            cacheCreate: s.cache_creation_tokens!,
            cacheRead: s.cache_read_tokens!,
          })
        : null;
      const throughput = snapshotThroughput({
        inputTokens: s.input_tokens,
        outputTokens: s.output_tokens,
        cacheWriteTokens: s.cache_creation_tokens,
        cacheReadTokens: s.cache_read_tokens,
        windowStart: s.window_start,
        windowEnd: s.window_end,
      });
      const mode = complete
        ? resolveWorkflowMode({
            inputTokens: s.input_tokens!,
            outputTokens: s.output_tokens!,
            cacheWriteTokens: s.cache_creation_tokens!,
            cacheReadTokens: s.cache_read_tokens!,
            assessment: s.workflow_mode,
            evidenceUrl: s.workflow_evidence_url,
          })
        : null;
      return {
        submissionId: s.submission_id,
        snapshotHash: typeof s.snapshot_hash === "string" ? s.snapshot_hash : null,
        submittedAt: s.submitted_at ?? "",
        platform: (s.platform ?? "other").toLowerCase(),
        window: s.window_type,
        periodStart: s.window_start,
        periodEnd: s.window_end,
        rulesetVersion: s.ruleset_version,
        inputTokens: s.input_tokens,
        outputTokens: s.output_tokens,
        cacheCreateTokens: s.cache_creation_tokens,
        cacheReadTokens: s.cache_read_tokens,
        yield_: cascade && !cascade.nonCompounding ? cascade.yield_ : null,
        snr: cascade?.snr ?? null,
        velocity: cascade?.velocity ?? null,
        leverage: cascade && !cascade.nonCompounding ? cascade.leverage : null,
        tokensPerDay: throughput?.processedTokensPerDay ?? null,
        workflowMode: mode,
        workflowModeVersion:
          mode === "hitl" ? "hcm-v1" : s.workflow_mode_version,
        workflowEvidenceUrl:
          mode === "agentic" ? s.workflow_evidence_url : null,
        modeAssessedAt: mode === "agentic" ? s.mode_assessed_at : null,
      };
    });
  } catch {
    return [];
  }
}

/**
 * Public watcher count for one operator — the same aggregate the
 * /api/v1/operators/{codename}/watch GET exposes. operator_watches grants
 * no SELECT to anon, so the count runs under the SERVICE-ROLE client
 * (getSupabaseService — never the anon fallback); watcher identity is never
 * returned, only the number. Returns 0 when no service client exists —
 * the profile degrades to "no watchers" rather than a fabricated count.
 */
export async function getOperatorWatchCount(
  codename: string,
): Promise<number> {
  const sb = getSupabaseServer();
  if (!sb) return 0;
  try {
    const { data: opData, error: opError } = await sb
      .from("operators_public")
      .select("operator_id")
      .ilike("codename", escapeLike(codename))
      .limit(1)
      .maybeSingle();
    if (opError) throw opError;
    const op = asDb<{ operator_id: string } | null>(opData);
    if (!op) return 0;
    const svc = getSupabaseService();
    if (!svc) return 0;
    const { count, error } = await svc
      .from("operator_watches")
      .select("operator_id", { count: "exact", head: true })
      .eq("operator_id", op.operator_id);
    if (error) throw error;
    return count ?? 0;
  } catch {
    return 0;
  }
}

/** Small read bound: one row per window is shown, a few per platform may carry a block. */
const INTEGRITY_ROW_LIMIT = 12;

/**
 * Latest signed Tokenpull Integrity block per window for ONE operator (profile
 * path only — never call this from a leaderboard-wide query). Reads only the
 * `integrity` sub-document of payload_json for rows that carry one, newest
 * first, bounded. Same public-visibility contract as getOperatorSnapshotRecords.
 * Returns [] when no block exists (the panel then renders nothing) and on any
 * read error. No migration: payload_json already stores the whole signed payload.
 */
export async function getOperatorIntegrity(
  codename: string,
): Promise<IntegrityEntry[]> {
  const sb = getSupabaseServer();
  if (!sb) return [];
  try {
    const { data: opData, error: opError } = await sb
      .from("operators_public")
      .select("operator_id, claimed, status, profile_visibility")
      .ilike("codename", escapeLike(codename))
      .limit(1)
      .maybeSingle();
    if (opError) throw opError;
    const op = asDb<{
      operator_id: string;
      claimed: boolean | null;
      status: string | null;
      profile_visibility: string | null;
    } | null>(opData);
    if (
      !op ||
      !op.claimed ||
      op.status === "retired" ||
      op.profile_visibility === "private"
    ) {
      return [];
    }
    // anon has no access to snapshot_submissions; the visibility check above is the gate.
    const svc = getSupabaseService();
    if (!svc) return [];
    const { data, error } = await svc
      .from("snapshot_submissions")
      .select("submitted_at, integrity:payload_json->integrity")
      .eq("operator_id", op.operator_id)
      .eq("status", "scored")
      .not("payload_json->integrity", "is", null)
      .order("submitted_at", { ascending: false })
      .limit(INTEGRITY_ROW_LIMIT);
    if (error) throw error;
    const rows =
      asDb<Array<{ submitted_at: string | null; integrity: unknown }> | null>(data) ?? [];
    return latestIntegrityPerWindow(
      rows.map((r) => ({
        submittedAt: r.submitted_at ?? "",
        block: parseIntegrityBlock(r.integrity),
      })),
    );
  } catch {
    return [];
  }
}
