import { describe, it, expect, vi, beforeEach } from "vitest";

const { enabled, queries, state } = vi.hoisted(() => ({
  enabled: vi.fn(async () => true),
  queries: [] as Array<{ ids?: string[]; limit?: number; table: string }>,
  state: { rows: [] as unknown[], error: null as unknown, throwIt: false, byCall: null as null | ((ids: string[], n: number) => unknown[]) },
}));

vi.mock("@/lib/flags", () => ({ integrityMarkEnabled: enabled }));
vi.mock("@/lib/infra/supabase/server", () => ({
  getSupabaseService: () => ({
    from: (table: string) => {
      const rec: { ids?: string[]; limit?: number; table: string } = { table };
      queries.push(rec);
      const q: Record<string, unknown> = {};
      const self = () => q;
      q.select = self; q.eq = self; q.not = self; q.order = self;
      q.in = (_c: string, ids: string[]) => { rec.ids = ids; return q; };
      q.limit = (n: number) => { rec.limit = n; return q; };
      q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        (state.throwIt
          ? Promise.reject(new Error("boom"))
          : Promise.resolve({
              data: (state.byCall ? state.byCall(rec.ids ?? [], queries.length) : state.rows).map((r) => ({
                op: { claimed: true, status: "active", profile_visibility: "public" }, ...(r as object),
              })),
              error: state.error,
            })
        ).then(res, rej);
      return q;
    },
  }),
}));

import { getIntegrityMarkWindows, getIntegrityMarks, withIntegrityMarks, markLiveOperators, CHUNK_CONCURRENCY } from "@/lib/board/integrity-marks";

const block = (window: string, sa: number | null) => ({
  tool: "tokenpull-integrity", version: "0.1.0", hash: "0123456789abcdef", window,
  checks: { source_agreement: { flags: sa, score: sa === null ? null : 1, codes: {} } },
  flagCount: sa ?? 0,
});

beforeEach(() => {
  enabled.mockReset(); enabled.mockResolvedValue(true);
  queries.length = 0;
  state.rows = []; state.error = null; state.throwIt = false; state.byCall = null;
});

describe("getIntegrityMarkWindows", () => {
  it("issues no query when the flag is off", async () => {
    enabled.mockResolvedValue(false);
    const m = await getIntegrityMarkWindows(["a", "b"]);
    expect(m.size).toBe(0);
    expect(queries).toHaveLength(0);
  });

  it("issues exactly one bounded query per page when on", async () => {
    state.rows = [{ operator_id: "a", integrity: block("30d", 0) }];
    const m = await getIntegrityMarkWindows(["a", "b", "a"]);
    expect(queries).toHaveLength(1);
    expect(queries[0].table).toBe("snapshot_submissions");
    expect(queries[0].ids).toEqual(["a", "b"]);
    expect(m.get("a")).toEqual({ window: "30d", flags: 0 });
  });

  it("chunks ids by 100 (bounded row limits) and caps the total", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `op${i}`);
    await getIntegrityMarkWindows(ids);
    expect(queries.map((q) => q.ids?.length)).toEqual([100, 100, 50]);
    for (const q of queries) expect(q.limit).toBeLessThanOrEqual(400);
    queries.length = 0;
    await getIntegrityMarkWindows(Array.from({ length: 5000 }, (_, i) => `x${i}`));
    expect(queries.reduce((n, q) => n + (q.ids?.length ?? 0), 0)).toBeLessThanOrEqual(2000);
  });

  it("gives no mark to private, retired or unclaimed operators", async () => {
    const ok = { claimed: true, status: "active", profile_visibility: "public" };
    const row = (operator_id: string, op: unknown) => ({ operator_id, integrity: block("30d", 0), op });
    state.rows = [
      row("shown", ok),
      row("private", { ...ok, profile_visibility: "private" }),
      row("retired", { ...ok, status: "retired" }),
      row("unclaimed", { ...ok, claimed: false }),
      row("unknown", null),
    ];
    const m = await getIntegrityMarkWindows(["shown", "private", "retired", "unclaimed", "unknown"]);
    expect([...m.keys()]).toEqual(["shown"]);
  });

  it("runs no query for an empty page", async () => {
    await getIntegrityMarkWindows([]);
    expect(queries).toHaveLength(0);
  });

  it("returns no marks on a query error or exception", async () => {
    state.rows = [{ operator_id: "a", integrity: block("7d", 0) }];
    state.error = { message: "x" };
    expect((await getIntegrityMarkWindows(["a"])).size).toBe(0);
    state.error = null; state.throwIt = true;
    expect((await getIntegrityMarkWindows(["a"])).size).toBe(0);
  });

  it("does not mark a block whose source_agreement did not run, or that is missing it", async () => {
    state.rows = [
      { operator_id: "a", integrity: block("7d", null) },
      { operator_id: "b", integrity: { ...block("7d", 0), checks: { record_integrity: { flags: 0, score: 1, codes: {} } } } },
      { operator_id: "c", integrity: block("90d", 2) },
    ];
    const m = await getIntegrityMarkWindows(["a", "b", "c"]);
    expect([...m.entries()]).toEqual([["c", { window: "90d", flags: 2 }]]);
  });

  it("the latest block decides: an older earning block does not rescue a newer non-earning one", async () => {
    state.rows = [
      { operator_id: "a", integrity: block("7d", null) },
      { operator_id: "a", integrity: block("30d", 0) },
    ];
    expect((await getIntegrityMarkWindows(["a"])).size).toBe(0);
  });
});

describe("starvation", () => {
  it("a heavy submitter filling the limit cannot starve others: one follow-up query, at most 2", async () => {
    const ids = ["heavy", "b", "c"];
    state.byCall = (want, n) =>
      n === 1
        ? Array.from({ length: 12 }, () => ({ operator_id: "heavy", integrity: block("7d", 0) }))
        : want.map((id) => ({ operator_id: id, integrity: block("30d", 1) }));
    const m = await getIntegrityMarkWindows(ids);
    expect(queries).toHaveLength(2);
    expect(queries[1].ids).toEqual(["b", "c"]);
    expect(m.get("heavy")?.window).toBe("7d");
    expect(m.get("b")).toEqual({ window: "30d", flags: 1 });
    expect(m.get("c")).toEqual({ window: "30d", flags: 1 });
  });

  it("no follow-up when the first read was not truncated", async () => {
    state.byCall = () => [{ operator_id: "a", integrity: block("7d", 0) }];
    await getIntegrityMarkWindows(["a", "b"]);
    expect(queries).toHaveLength(1);
  });

  it("a failing follow-up returns no marks", async () => {
    let n = 0;
    state.byCall = () => { n++; return n === 1 ? Array.from({ length: 8 }, () => ({ operator_id: "a", integrity: block("7d", 0) })) : []; };
    const m = await getIntegrityMarkWindows(["a", "b"]);
    expect(queries.length).toBeLessThanOrEqual(2);
    expect(m.get("a")?.window).toBe("7d");
  });
});

describe("fan-out and partial failure", () => {
  it("runs at most 3 chunks at a time", async () => {
    let inFlight = 0; let peak = 0;
    state.byCall = () => [];
    const orig = state.byCall;
    state.byCall = (ids, n) => { inFlight++; peak = Math.max(peak, inFlight); queueMicrotask(() => { inFlight--; }); return orig(ids, n); };
    await getIntegrityMarks(Array.from({ length: 1000 }, (_, i) => `op${i}`));
    expect(queries).toHaveLength(10);
    expect(peak).toBeLessThanOrEqual(CHUNK_CONCURRENCY);
  });

  it("honors maxTotal", async () => {
    await getIntegrityMarks(Array.from({ length: 500 }, (_, i) => `op${i}`), { maxTotal: 150 });
    expect(queries.reduce((n, q) => n + (q.ids?.length ?? 0), 0)).toBe(150);
  });

  it("a failed chunk loses only its own marks; allFailed only when every chunk failed", async () => {
    state.byCall = (ids) => {
      if (ids[0] === "op100") throw new Error("boom");
      return ids.slice(0, 1).map((id) => ({ operator_id: id, integrity: block("7d", 0) }));
    };
    const ids = Array.from({ length: 200 }, (_, i) => `op${i}`);
    const r = await getIntegrityMarks(ids);
    expect([...r.marks.keys()]).toEqual(["op0"]);
    expect(r.allFailed).toBe(false);
    state.byCall = () => { throw new Error("boom"); };
    expect((await getIntegrityMarks(ids)).allFailed).toBe(true);
  });

  it("flag off or empty page is not a failure", async () => {
    enabled.mockResolvedValue(false);
    expect((await getIntegrityMarks(["a"])).allFailed).toBe(false);
  });
});

describe("markLiveOperators", () => {
  it("attaches marks and always strips oid; flag off still strips oid with no query", async () => {
    state.rows = [{ operator_id: "b", integrity: block("30d", 2) }];
    const ops = [{ oid: "a", codename: "a" }, { oid: "b", codename: "b" }] as Array<{ oid?: string; codename: string; integrityWindow?: string | null; integrityFlags?: number | null }>;
    const { ops: out } = await markLiveOperators(ops);
    expect(out.map((o) => o.codename)).toEqual(["a", "b"]);
    expect(out.every((o) => !("oid" in o))).toBe(true);
    expect(out[1]).toMatchObject({ integrityWindow: "30d", integrityFlags: 2 });
    expect(out[0].integrityWindow).toBeUndefined();
    queries.length = 0;
    enabled.mockResolvedValue(false);
    const { ops: off } = await markLiveOperators(ops);
    expect(queries).toHaveLength(0);
    expect(off.every((o) => !("oid" in o) && o.integrityWindow === undefined)).toBe(true);
  });
});

describe("withIntegrityMarks", () => {
  it("only sets integrityWindow, never reorders or drops entries", async () => {
    state.rows = [{ operator_id: "b", integrity: block("all", 0) }];
    const rows = [{ operator: { operator_id: "a" } }, { operator: { operator_id: "b" } }];
    const entries = [{ id: "a" }, { id: "b" }] as Array<{ id: string; integrityWindow?: string | null; integrityFlags?: number | null }>;
    const out = await withIntegrityMarks(rows, entries);
    expect(out.map((e) => e.id)).toEqual(["a", "b"]);
    expect(out[0].integrityWindow).toBeUndefined();
    expect(out[1].integrityWindow).toBe("all");
    expect(out[1].integrityFlags).toBe(0);
  });
});
