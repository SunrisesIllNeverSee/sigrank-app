/**
 * lib/board/integrity-marks.ts — per-page feed for the board's flag-gated
 * "integrity checked · <window>" mark.
 *
 * Egress rules: runs only when integrityMarkEnabled() is true (zero queries
 * while the flag is off); ONE bounded query for the operators on the rendered
 * page (ids deduped, hard cap 100); never a table-wide read; any error returns
 * no marks. Show-only: the result never filters or reorders rows.
 *
 * Design rule: a block earns the mark only if its source_agreement check ran
 * (flags not null). A report without check 2 gets no mark.
 */

import { getSupabaseServer } from "@/lib/infra/supabase/server";
import { integrityMarkEnabled } from "@/lib/flags";
import { parseIntegrityBlock, type IntegrityBlock } from "@/lib/integrity/model";

export const INTEGRITY_MARK_MAX_IDS = 100;
/** A few submissions per operator (platforms/windows) so the newest block per operator is in range. */
const ROWS_PER_ID = 4;

/** True when the block's source_agreement check ran. */
export function blockEarnsMark(block: IntegrityBlock | null): boolean {
  const c = block?.checks?.source_agreement;
  return !!c && c.flags !== null && c.flags !== undefined;
}

/** operator_id -> window of the operator's latest block, only for blocks that earn the mark. */
export async function getIntegrityMarkWindows(
  operatorIds: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    if (!(await integrityMarkEnabled())) return out;
    const ids = [...new Set(operatorIds.filter(Boolean))].slice(0, INTEGRITY_MARK_MAX_IDS);
    if (ids.length === 0) return out;
    const sb = getSupabaseServer();
    if (!sb) return out;
    const { data, error } = await sb
      .from("snapshot_submissions")
      .select("operator_id, integrity:payload_json->integrity")
      .in("operator_id", ids)
      .eq("status", "scored")
      .not("payload_json->integrity", "is", null)
      .order("submitted_at", { ascending: false })
      .limit(ids.length * ROWS_PER_ID);
    if (error || !Array.isArray(data)) return out;
    const seen = new Set<string>();
    for (const r of data as Array<{ operator_id: string; integrity: unknown }>) {
      if (seen.has(r.operator_id)) continue;
      seen.add(r.operator_id); // latest block decides, even if it does not earn the mark
      const block = parseIntegrityBlock(r.integrity);
      if (block && blockEarnsMark(block)) out.set(r.operator_id, block.window);
    }
    return out;
  } catch {
    return new Map();
  }
}

/** Attach integrityWindow to entries built from `rows` (same order). Show-only. */
export async function withIntegrityMarks<E extends { integrityWindow?: string | null }>(
  rows: Array<{ operator: { operator_id: string } }>,
  entries: E[],
): Promise<E[]> {
  const marks = await getIntegrityMarkWindows(rows.map((r) => r.operator.operator_id));
  if (marks.size === 0) return entries;
  return entries.map((e, i) => {
    const w = marks.get(rows[i]?.operator.operator_id);
    return w ? { ...e, integrityWindow: w } : e;
  });
}
