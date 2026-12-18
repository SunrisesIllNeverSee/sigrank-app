/**
 * lib/board/batched-windows.ts — submission-based batch tracking for
 * rolled-forward 90d and all-time token totals.
 *
 * PROBLEM: Users lose all-time totals when platforms delete old session log
 * files. The `all` window re-reads local files on every run — when Claude
 * Code purges old .jsonl files, those tokens vanish from every window
 * including `all`. The user's lifetime yield erodes instead of growing.
 *
 * SOLUTION: Track tokens by submission deltas. Each submission captures the
 * current total; the difference between submissions is a batch with its own
 * 90-day clock. The baseline + all deltas = all-time, and it never decreases.
 *
 * DATA SOURCE: snapshot_submissions (append-only, already stores every verified
 * submission with pillars + timestamp + payload_json containing platform.primary).
 * This is a COMPUTED VIEW over existing data — no migration needed.
 *
 * MODEL (high-water rule; full detail in batched-windows-core.ts):
 *   B0 = first submission's all-time pillars (baseline)
 *   D_n = max(0, S_n - HW_{n-1}) per pillar, HW = running max of earlier
 *         submissions in the same platform series. A failed/partial read (a dip,
 *         even to 0) followed by a normal read therefore adds nothing twice.
 *   TRADEOFF: after genuine log deletion, new work counts only once the total
 *         exceeds the old high — undercount, never double-count. A per-day
 *         ledger is the future full fix.
 *   payload_json.platform.counting_version: when it changes between consecutive
 *         submissions of a platform, a new baseline starts there (earlier batches
 *         dropped; computed only, no rows touched).
 *
 * WINDOWS at time T:
 *   90d = sum of batches where (T - batch.date) <= 90 days
 *   all = B0 + D1 + D2 + ... (all batches)
 *   7d/30d = NOT computed here (read from latest metric_snapshots — files
 *            <30d old are safe from deletion)
 */

import {
  getSupabaseServer,
  getSupabaseService,
} from "@/lib/infra/supabase/server";
import {
  computeBatchedWindowsFromRows,
  type BatchedWindows,
  type SubmissionRow,
} from "./batched-windows-core";

export { computeBatchedWindowsFromRows };
export type {
  Batch,
  BatchedWindows,
  PlatformBatched,
  Pillars,
  SubmissionRow,
} from "./batched-windows-core";

/**
 * Compute rolled-forward 90d and all-time pillars from submission history.
 *
 * Reads `snapshot_submissions` (append-only) for the operator, filtered to
 * `window_type = 'all_time'`, sorted by `submitted_at ASC`. Groups by
 * platform (from `payload_json->platform->primary`) and delegates to the pure
 * computeBatchedWindowsFromRows (high-water rule, counting_version reset; see
 * batched-windows-core.ts).
 *
 * @param operatorId UUID of the operator
 * @returns Batched windows per platform + combined, or null if no data
 */
export async function computeBatchedWindows(
  operatorId: string,
): Promise<BatchedWindows | null> {
  // snapshot_submissions is not readable with the anon key (no anon SELECT
  // grant), and since #362 getSupabaseServer() prefers anon — so this read
  // silently returned null for every operator. Read with the service client
  // (server-side only; the route exposes aggregate pillars, never rows), and
  // fall back to the public client when no service key is configured.
  const svc = getSupabaseService();
  if (!svc)
    console.warn(
      "[batched-windows] no service key: falling back to the public client, which cannot read snapshot_submissions; lifetime windows will be missing",
    );
  const sb = svc ?? getSupabaseServer();
  if (!sb) return null;

  try {
    // Query all all_time submissions for this operator, oldest first.
    // Paginated (PostgREST caps at 1000 rows per request).
    const allRows: SubmissionRow[] = [];
    let offset = 0;
    const pageSize = 1000;
    // Safety ceiling: 365 daily submissions × 10 platforms = 3650.
    const maxRows = 10_000;

    for (;;) {
      const { data, error } = await sb
        .from("snapshot_submissions")
        .select(
          "submitted_at, window_type, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens, platform:payload_json->platform",
        )
        .eq("operator_id", operatorId)
        .eq("window_type", "all_time")
        .eq("status", "scored")
        .order("submitted_at", { ascending: true })
        .range(offset, offset + pageSize - 1);

      if (error) throw error;
      // Only payload_json.platform is selected (primary + counting_version),
      // not the whole payload; rebuild the shape the core expects.
      const rows = ((data ?? []) as Array<
        Omit<SubmissionRow, "payload_json"> & {
          platform: NonNullable<SubmissionRow["payload_json"]>["platform"] | null;
        }
      >).map(({ platform, ...r }) => ({
        ...r,
        payload_json: platform ? { platform } : null,
      })) as SubmissionRow[];
      allRows.push(...rows);
      if (rows.length < pageSize) break;
      offset += pageSize;
      if (allRows.length >= maxRows) break;
    }

    if (allRows.length === 0) return null;

    return computeBatchedWindowsFromRows(allRows);
  } catch (e) {
    // Graceful degradation: return null → caller falls back to metric_snapshots.
    console.warn(
      "[batched-windows] submission-history read failed; lifetime windows omitted:",
      (e as { message?: string })?.message ?? e,
    );
    return null;
  }
}

