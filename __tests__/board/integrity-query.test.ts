import { describe, it, expect, vi, beforeEach } from "vitest";

const calls: Array<{ table: string; select?: string; filters: string[]; limit?: number }> = [];
let integrityRows: unknown[] = [];
let opRow: unknown = {
  operator_id: "op-1", claimed: true, status: "active", profile_visibility: "public",
};

function chain(table: string) {
  const rec = { table, select: undefined as string | undefined, filters: [] as string[], limit: undefined as number | undefined };
  calls.push(rec);
  const q: Record<string, unknown> = {};
  const self = () => q;
  q.select = (s: string) => { rec.select = s; return q; };
  q.ilike = self; q.order = self;
  q.eq = (c: string, v: unknown) => { rec.filters.push(`eq:${c}=${String(v)}`); return q; };
  q.not = (c: string) => { rec.filters.push(`not:${c}`); return q; };
  q.limit = (n: number) => { rec.limit = n; return q; };
  q.maybeSingle = () => Promise.resolve({ data: opRow, error: null });
  q.then = (res: (v: unknown) => unknown) =>
    Promise.resolve({ data: table === "snapshot_submissions" ? integrityRows : [], error: null }).then(res);
  return q;
}

vi.mock("@/lib/infra/supabase/server", () => ({
  getSupabaseServer: () => ({ from: (t: string) => chain(t) }),
  getSupabaseService: () => ({ from: (t: string) => chain(t) }),
}));

import { getOperatorIntegrity } from "@/lib/board/queries";

const block = (window: string) => ({
  tool: "tokenpull-integrity", version: "0.1.0", hash: "0123456789abcdef", window,
  checks: { record_integrity: { flags: 0, score: 1, codes: {} } }, flagCount: 0,
});

beforeEach(() => {
  calls.length = 0;
  integrityRows = [];
  opRow = { operator_id: "op-1", claimed: true, status: "active", profile_visibility: "public" };
});

describe("getOperatorIntegrity (single-profile path)", () => {
  it("is operator-scoped, bounded and reads only the integrity sub-document", async () => {
    integrityRows = [{ submitted_at: "2026-12-04T00:00:00Z", integrity: block("7d") }];
    const out = await getOperatorIntegrity("test-op");
    expect(out).toHaveLength(1);
    const snap = calls.find((c) => c.table === "snapshot_submissions")!;
    expect(snap.filters).toContain("eq:operator_id=op-1");
    expect(snap.select).toContain("payload_json->integrity");
    expect(snap.select).not.toContain("*");
    expect(snap.limit).toBeLessThanOrEqual(12);
  });

  it("returns [] (panel hidden) when no row carries a block", async () => {
    expect(await getOperatorIntegrity("test-op")).toEqual([]);
  });

  it("returns [] for private, retired or unclaimed operators without touching submissions", async () => {
    for (const patch of [{ profile_visibility: "private" }, { status: "retired" }, { claimed: false }]) {
      calls.length = 0;
      opRow = { operator_id: "op-1", claimed: true, status: "active", profile_visibility: "public", ...patch };
      expect(await getOperatorIntegrity("test-op")).toEqual([]);
      expect(calls.some((c) => c.table === "snapshot_submissions")).toBe(false);
    }
  });

  it("drops malformed stored blocks", async () => {
    integrityRows = [{ submitted_at: "2026-12-04T00:00:00Z", integrity: { tool: "x" } }];
    expect(await getOperatorIntegrity("test-op")).toEqual([]);
  });
});
