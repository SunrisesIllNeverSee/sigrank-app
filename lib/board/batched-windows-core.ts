/**
 * lib/board/batched-windows-core.ts — pure (dependency-free) computation behind
 * lib/board/batched-windows.ts. Split out so unit tests can import the real code.
 *
 * RULE (high-water): per platform series, per pillar,
 *   B0   = first submission's pillars (baseline)
 *   D_n  = max(0, S_n - HW_{n-1})   where HW_{n-1} = running max of S_1..S_{n-1}
 *   all  = B0 + D_1 + ... + D_n
 * Measuring against the high-water mark (not the previous reading) means a
 * failed/partial read (a dip, even to zero) followed by a normal read does not
 * re-add the whole total.
 *
 * TRADEOFF: after genuine log deletion, new work counts only once the total
 * climbs past the old high. That undercounts; it never double-counts. A per-day
 * ledger is the future full fix.
 *
 * COUNTING VERSION: payload_json.platform.counting_version (optional string)
 * marks a change in how a platform is counted. When it differs from the previous
 * submission's value in the same platform series (absent/null counts as a value),
 * a NEW baseline starts at that submission and earlier batches for the platform
 * are dropped. Resets are forward-only: rows carrying an already-superseded
 * version (old client, downgrade) are skipped entirely: the new local read already contains the full history. Computed
 * only; no rows are changed. The reset baseline counts toward `all` only, so
 * the 90d window for a reset platform rebuilds from zero after the reset
 * (undercount, by design). A single over-high read freezes `all` until real
 * totals pass it; the clearing path is a counting_version bump (by design).
 */

// ── Types ───────────────────────────────────────────────────────────────────

/** The four canonical token pillars. */
export interface Pillars {
  input: number;
  output: number;
  cacheCreate: number;
  cacheRead: number;
}

/** A single batch in the submission history. */
export interface Batch {
  /** ISO date string (submitted_at). */
  date: string;
  /**
   * 'baseline' for the first submission, 'delta' for subsequent ones,
   * 'reset_baseline' for the first submission of a new counting_version.
   */
  type: "baseline" | "delta" | "reset_baseline";
  /** Token pillars for this batch. */
  pillars: Pillars;
  /** Days since this batch's submission date (at query time). */
  ageDays: number;
}

/** Batched windows for a single platform. */
export interface PlatformBatched {
  /** Rolled-forward 90d pillars (sum of batches <=90 days old). */
  "90d": Pillars;
  /**
   * All-time pillars (sum of all batches). Does not decrease between
   * submissions, except at a counting_version reset, where it restarts from
   * the new baseline and can drop.
   */
  all: Pillars;
  /** Full batch history for transparency/debugging. */
  batches: Batch[];
  /** Number of submissions archived for this platform. */
  submissionCount: number;
  /** Stale-version rows skipped (not part of submissionCount). */
  ignoredCount: number;
  /** Date of the first (baseline) submission, ISO string. */
  baselineDate: string | null;
}

/** Batched windows for all platforms + combined. */
export interface BatchedWindows {
  perPlatform: Record<string, PlatformBatched>;
  combined: {
    "90d": Pillars;
    all: Pillars;
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

export const ZERO_PILLARS: Pillars = {
  input: 0,
  output: 0,
  cacheCreate: 0,
  cacheRead: 0,
};

/** Per-field growth above the high-water mark, clamped at 0. */
function deltaAboveHighWater(hw: Pillars, curr: Pillars): Pillars {
  return {
    input: Math.max(0, curr.input - hw.input),
    output: Math.max(0, curr.output - hw.output),
    cacheCreate: Math.max(0, curr.cacheCreate - hw.cacheCreate),
    cacheRead: Math.max(0, curr.cacheRead - hw.cacheRead),
  };
}

/** Add two pillar objects field-by-field. */
function addPillars(a: Pillars, b: Pillars): Pillars {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheCreate: a.cacheCreate + b.cacheCreate,
    cacheRead: a.cacheRead + b.cacheRead,
  };
}

/** Days between two ISO timestamps (floor). */
function daysBetween(fromIso: string, toMs: number): number {
  return Math.floor((toMs - new Date(fromIso).getTime()) / 86_400_000);
}

// ── Raw DB row shape ────────────────────────────────────────────────────────

export interface SubmissionRow {
  submitted_at: string;
  window_type: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_creation_tokens: number | null;
  cache_read_tokens: number | null;
  payload_json: {
    platform?: { primary?: string; counting_version?: string | null };
  } | null;
}

/** Per-field running maximum. */
function maxPillars(a: Pillars, b: Pillars): Pillars {
  return {
    input: Math.max(a.input, b.input),
    output: Math.max(a.output, b.output),
    cacheCreate: Math.max(a.cacheCreate, b.cacheCreate),
    cacheRead: Math.max(a.cacheRead, b.cacheRead),
  };
}

/**
 * Pure function: compute batched windows from a pre-fetched submission list
 * (all_time, scored, oldest first). No Supabase dependency.
 */
export function computeBatchedWindowsFromRows(
  rows: SubmissionRow[],
  nowMs: number = Date.now(),
): BatchedWindows | null {
  if (rows.length === 0) return null;

  const byPlatform = new Map<string, SubmissionRow[]>();
  for (const row of rows) {
    const platform = row.payload_json?.platform?.primary ?? "other";
    const arr = byPlatform.get(platform);
    if (arr) arr.push(row);
    else byPlatform.set(platform, [row]);
  }

  const perPlatform: Record<string, PlatformBatched> = {};
  let combined90d = { ...ZERO_PILLARS };
  let combinedAll = { ...ZERO_PILLARS };

  for (const [platform, platformRows] of byPlatform) {
    let batches: Batch[] = [];
    let highWater: Pillars | null = null;
    let currentVersion: string | null = null;
    const seenVersions = new Set<string | null>();
    let isReset = false;
    let ignoredCount = 0;

    platformRows.forEach((row, i) => {
      const pillars: Pillars = {
        input: row.input_tokens ?? 0,
        output: row.output_tokens ?? 0,
        cacheCreate: row.cache_creation_tokens ?? 0,
        cacheRead: row.cache_read_tokens ?? 0,
      };
      const version = row.payload_json?.platform?.counting_version ?? null;

      // Resets are forward-only. A version not seen before in this series
      // starts a new baseline; a row whose version was already superseded
      // (an old client on another device, or a downgrade) is ignored entirely:
      // no delta, and it does not move the high-water mark.
      if (i === 0) {
        currentVersion = version;
        seenVersions.add(version);
      } else if (version !== currentVersion) {
        if (seenVersions.has(version)) {
          ignoredCount++;
          return;
        }
        isReset = true;
        batches = [];
        highWater = null;
        currentVersion = version;
        seenVersions.add(version);
      }

      const ageDays = daysBetween(row.submitted_at, nowMs);
      if (highWater === null) {
        batches.push({
          date: row.submitted_at,
          type: isReset ? "reset_baseline" : "baseline",
          pillars,
          ageDays,
        });
        isReset = false;
        highWater = pillars;
      } else {
        batches.push({
          date: row.submitted_at,
          type: "delta",
          pillars: deltaAboveHighWater(highWater, pillars),
          ageDays,
        });
        highWater = maxPillars(highWater, pillars);
      }
    });

    let p90d = { ...ZERO_PILLARS };
    let pAll = { ...ZERO_PILLARS };
    for (const batch of batches) {
      pAll = addPillars(pAll, batch.pillars);
      // A reset baseline is a full lifetime read, not recent work: all only.
      if (batch.type !== "reset_baseline" && batch.ageDays <= 90) {
        p90d = addPillars(p90d, batch.pillars);
      }
    }

    const baselineBatch = batches.find((b) => b.type !== "delta");
    perPlatform[platform] = {
      "90d": p90d,
      all: pAll,
      batches,
      submissionCount: platformRows.length - ignoredCount,
      ignoredCount,
      baselineDate: baselineBatch?.date ?? null,
    };

    // "multi" is the cross-platform cascade (sum of the individual platforms);
    // including it in the combined total would double-count every platform.
    if (platform !== "multi") {
      combined90d = addPillars(combined90d, p90d);
      combinedAll = addPillars(combinedAll, pAll);
    }
  }

  return { perPlatform, combined: { "90d": combined90d, all: combinedAll } };
}
