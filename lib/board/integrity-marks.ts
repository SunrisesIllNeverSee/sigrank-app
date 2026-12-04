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

export interface IntegrityMarkInfo {
  window: string;
  flags: number;
}

type Row = { operator_id: string; integrity: unknown };

/**
 * operator_id -> latest block's window + flag count, only for blocks that earn the
 * mark. At most 2 queries per page: the first reads the newest block rows for the
 * page (limit ids x 4); any page operator absent from it (a heavy submitter can
 * fill the limit) gets ONE follow-up query for just those ids, also capped.
 */
async function markChunk(ids: string[]): Promise<Map<string, IntegrityMarkInfo> | null> {
  const out = new Map<string, IntegrityMarkInfo>();
  try {
    const sb = getSupabaseServer();
    if (!sb) return null;

    const read = async (want: string[]): Promise<Row[] | null> => {
      const { data, error } = await sb
        .from("snapshot_submissions")
        .select("operator_id, integrity:payload_json->integrity")
        .in("operator_id", want)
        .eq("status", "scored")
        .not("payload_json->integrity", "is", null)
        .order("submitted_at", { ascending: false })
        .limit(want.length * ROWS_PER_ID);
      if (error || !Array.isArray(data)) return null;
      return data as Row[];
    };

    const seen = new Set<string>();
    const consume = (rows: Row[]) => {
      for (const r of rows) {
        if (seen.has(r.operator_id)) continue;
        seen.add(r.operator_id); // latest block decides, even if it does not earn the mark
        const block = parseIntegrityBlock(r.integrity);
        if (block && blockEarnsMark(block)) {
          out.set(r.operator_id, { window: block.window, flags: block.flagCount });
        }
      }
    };

    const first = await read(ids);
    if (!first) return null;
    consume(first);
    const missing = ids.filter((id) => !seen.has(id));
    if (missing.length > 0 && first.length >= ids.length * ROWS_PER_ID) {
      // The limit was hit, so some operators may have been crowded out.
      const second = await read(missing);
      if (!second) return null;
      consume(second);
    }
    return out;
  } catch {
    return null;
  }
}

/** Largest response a surface may mark (the board API's own row ceiling). */
export const INTEGRITY_MARK_MAX_TOTAL = 2000;

/**
 * Flag-gated, fail-closed feed for the ids in ONE response (never table-wide).
 * Ids are deduped, capped at INTEGRITY_MARK_MAX_TOTAL and read in chunks of
 * INTEGRITY_MARK_MAX_IDS (each chunk is at most 2 bounded queries, and only
 * operators that carry a block return rows). Any failed chunk drops all marks.
 */
export async function getIntegrityMarkWindows(
  operatorIds: string[],
): Promise<Map<string, IntegrityMarkInfo>> {
  try {
    if (!(await integrityMarkEnabled())) return new Map();
    const ids = [...new Set(operatorIds.filter(Boolean))].slice(0, INTEGRITY_MARK_MAX_TOTAL);
    if (ids.length === 0) return new Map();
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += INTEGRITY_MARK_MAX_IDS) {
      chunks.push(ids.slice(i, i + INTEGRITY_MARK_MAX_IDS));
    }
    const parts = await Promise.all(chunks.map(markChunk));
    const out = new Map<string, IntegrityMarkInfo>();
    for (const part of parts) {
      if (!part) return new Map();
      for (const [k, v] of part) out.set(k, v);
    }
    return out;
  } catch {
    return new Map();
  }
}

/** Attach integrityWindow/integrityFlags to entries built from `rows` (same order). Show-only. */
export async function withIntegrityMarks<
  E extends { integrityWindow?: string | null; integrityFlags?: number | null },
>(rows: Array<{ operator: { operator_id: string } }>, entries: E[]): Promise<E[]> {
  const marks = await getIntegrityMarkWindows(rows.map((r) => r.operator.operator_id));
  if (marks.size === 0) return entries;
  return entries.map((e, i) => {
    const m = marks.get(rows[i]?.operator.operator_id);
    return m ? { ...e, integrityWindow: m.window, integrityFlags: m.flags } : e;
  });
}

/**
 * Live-board operators carry `oid` (operator_id) only so this feed can key on it.
 * Attach integrityWindow/integrityFlags and always drop `oid` from the payload.
 */
export async function markLiveOperators<
  O extends { oid?: string; integrityWindow?: string | null; integrityFlags?: number | null },
>(ops: O[]): Promise<O[]> {
  const marks = await getIntegrityMarkWindows(ops.map((o) => o.oid ?? ""));
  return ops.map((o) => {
    const { oid, ...rest } = o;
    const m = oid ? marks.get(oid) : undefined;
    return (m ? { ...rest, integrityWindow: m.window, integrityFlags: m.flags } : rest) as O;
  });
}
