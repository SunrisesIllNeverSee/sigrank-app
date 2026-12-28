/**
 * lib/board/integrity-marks.ts — per-page feed for the board's flag-gated
 * "integrity checked · <window>" mark.
 *
 * Egress rules: runs only when integrityMarkEnabled() is true (zero queries
 * while the flag is off); reads only the ids of the rows in ONE response (deduped,
 * capped per surface), in chunks of 100 run at most CHUNK_CONCURRENCY at a time;
 * never a table-wide read. A failed chunk loses only its own marks. Show-only:
 * the result never filters or reorders rows. (History: unbounded full-table pulls
 * caused the 2026-11 Supabase egress block, so every read here is id-bounded and
 * the fan-out is limited.)
 *
 * Design rule: a block earns the mark only if its source_agreement check ran
 * (flags not null). A report without check 2 gets no mark.
 */

import { getSupabaseService } from "@/lib/infra/supabase/server";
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

type Row = {
  operator_id: string;
  integrity: unknown;
  op: { claimed: boolean | null; status: string | null; profile_visibility: string | null } | null;
};

/** The service client bypasses row security, so apply the profile's own rule (getOperatorIntegrity). */
function mayShow(op: Row["op"]): boolean {
  return !!op && op.claimed === true && op.status !== "retired" && op.profile_visibility !== "private";
}

/**
 * One chunk (<= 100 ids): at most 2 queries. The first reads the newest block rows
 * (limit ids x 4); if that limit was hit, any id absent from it (a heavy submitter
 * can crowd others out) gets ONE follow-up query. Returns null when a query fails.
 */
async function markChunk(ids: string[]): Promise<Map<string, IntegrityMarkInfo> | null> {
  const out = new Map<string, IntegrityMarkInfo>();
  try {
    const sb = getSupabaseService();
    if (!sb) return null;

    const read = async (want: string[]): Promise<Row[] | null> => {
      const { data, error } = await sb
        .from("snapshot_submissions")
        .select("operator_id, integrity:payload_json->integrity, op:operators!inner(claimed, status, profile_visibility)")
        .in("operator_id", want)
        .eq("status", "scored")
        .not("payload_json->integrity", "is", null)
        .order("submitted_at", { ascending: false })
        .limit(want.length * ROWS_PER_ID);
      if (error || !Array.isArray(data)) return null;
      return data as unknown as Row[];
    };

    const seen = new Set<string>();
    const consume = (rows: Row[]) => {
      for (const r of rows) {
        if (seen.has(r.operator_id)) continue;
        seen.add(r.operator_id); // latest block decides, even if it does not earn the mark
        const block = parseIntegrityBlock(r.integrity);
        if (mayShow(r.op) && block && blockEarnsMark(block)) {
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
/** Chunks in flight at once, so a big page cannot fan out 20+ parallel queries. */
export const CHUNK_CONCURRENCY = 3;

export interface IntegrityMarkResult {
  marks: Map<string, IntegrityMarkInfo>;
  /** True only when chunks were attempted and every one failed: callers must not cache such a response. */
  allFailed: boolean;
}

/**
 * Flag-gated feed for the ids in ONE response (never table-wide). Ids are deduped
 * and capped at `maxTotal`; chunks run with limited concurrency; a failed chunk
 * drops only its own marks.
 */
export async function getIntegrityMarks(
  operatorIds: string[],
  opts: { maxTotal?: number } = {},
): Promise<IntegrityMarkResult> {
  const empty: IntegrityMarkResult = { marks: new Map(), allFailed: false };
  try {
    if (!(await integrityMarkEnabled())) return empty;
    const cap = Math.min(opts.maxTotal ?? INTEGRITY_MARK_MAX_TOTAL, INTEGRITY_MARK_MAX_TOTAL);
    const ids = [...new Set(operatorIds.filter(Boolean))].slice(0, cap);
    if (ids.length === 0) return empty;
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += INTEGRITY_MARK_MAX_IDS) {
      chunks.push(ids.slice(i, i + INTEGRITY_MARK_MAX_IDS));
    }
    const parts: Array<Map<string, IntegrityMarkInfo> | null> = new Array(chunks.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < chunks.length) {
        const idx = next++;
        parts[idx] = await markChunk(chunks[idx]);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CHUNK_CONCURRENCY, chunks.length) }, worker),
    );
    const marks = new Map<string, IntegrityMarkInfo>();
    for (const part of parts) if (part) for (const [k, v] of part) marks.set(k, v);
    return { marks, allFailed: parts.every((p) => p === null) };
  } catch {
    return { marks: new Map(), allFailed: true };
  }
}

export async function getIntegrityMarkWindows(
  operatorIds: string[],
  opts: { maxTotal?: number } = {},
): Promise<Map<string, IntegrityMarkInfo>> {
  return (await getIntegrityMarks(operatorIds, opts)).marks;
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

type LiveMarkable = {
  oid?: string;
  integrityWindow?: string | null;
  integrityFlags?: number | null;
};

/**
 * THE serialize boundary for live-board operators: attaches marks and ALWAYS drops
 * the server-only `oid`. Every caller that ships a LiveOperator payload must pass
 * it through here.
 */
export function applyLiveMarks<O extends LiveMarkable>(
  ops: O[],
  marks: Map<string, IntegrityMarkInfo>,
): O[] {
  return ops.map((o) => {
    const { oid, ...rest } = o;
    const m = oid ? marks.get(oid) : undefined;
    return (m ? { ...rest, integrityWindow: m.window, integrityFlags: m.flags } : rest) as O;
  });
}

export async function markLiveOperators<O extends LiveMarkable>(
  ops: O[],
): Promise<{ ops: O[]; allFailed: boolean }> {
  const { marks, allFailed } = await getIntegrityMarks(ops.map((o) => o.oid ?? ""));
  return { ops: applyLiveMarks(ops, marks), allFailed };
}
