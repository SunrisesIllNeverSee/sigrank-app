import { describe, it, expect, vi, beforeEach } from "vitest";

const { enabled, queries, state, rowsRef, lb } = vi.hoisted(() => ({
  enabled: vi.fn(async () => true),
  queries: [] as Array<{ ids?: string[] }>,
  state: { data: [] as unknown[], error: null as unknown },
  rowsRef: { rows: [] as unknown[] },
  lb: { fn: vi.fn(async (..._a: unknown[]) => [] as unknown[]) },
}));

vi.mock("@/lib/flags", () => ({ integrityMarkEnabled: enabled }));
vi.mock("@/lib/board", () => ({
  getLeaderboard: (...a: unknown[]) => (lb.fn as unknown as (...x: unknown[]) => unknown)(...a),
  getLiveBoardInitialState: async () => ({
    meta: { generatedAt: "t" }, totalOperators: 2,
    operators: [{ oid: "id0", codename: "c0" }, { oid: "id1", codename: "c1" }],
  }),
}));
vi.mock("@/lib/board/api-leaderboard", () => ({
  LEADERBOARD_CACHE_CONTROL: "public",
  LEADERBOARD_MAX_LIMIT: 2000,
  serializeLeaderboardEntry: (r: { operator: { operator_id: string; codename: string } }) => ({
    operator_id: r.operator.operator_id,
    codename: r.operator.codename,
  }),
}));
vi.mock("@/lib/infra/api-gate", () => ({
  rateLimit: () => ({ ok: true }),
  rateLimitHeaders: () => ({}),
  rateLimitedResponse: () => new Response("x", { status: 429 }),
  enforceListGate: (_r: unknown, n: number) => ({ limit: n, gated: false }),
}));
vi.mock("@/lib/infra/supabase/server", () => ({
  getSupabaseService: () => ({
    from: () => {
      const rec: { ids?: string[] } = {};
      queries.push(rec);
      const q: Record<string, unknown> = {};
      const self = () => q;
      q.select = self; q.eq = self; q.not = self; q.order = self; q.limit = self;
      q.in = (_c: string, ids: string[]) => { rec.ids = ids; return q; };
      q.then = (res: (v: unknown) => unknown) =>
        Promise.resolve({
          data: Array.isArray(state.data)
            ? state.data.map((r) => ({ op: { claimed: true, status: "active", profile_visibility: "public" }, ...(r as object) }))
            : state.data,
          error: state.error,
        }).then(res);
      return q;
    },
  }),
}));

import { GET } from "@/app/api/v1/leaderboard/route";
import { GET as LIVE_GET } from "@/app/api/live-board/route";
import { NextRequest } from "next/server";

const block = (window: string, sa: number | null) => ({
  tool: "tokenpull-integrity", version: "0.1.0", hash: "0123456789abcdef", window,
  checks: { source_agreement: { flags: sa, score: 1, codes: {} } }, flagCount: sa ?? 0,
});
const req = (qs = "") => new NextRequest(`http://localhost/api/v1/leaderboard${qs}`);
const mkRows = (n: number, offset = 0) =>
  Array.from({ length: n }, (_, i) => ({ operator: { operator_id: `id${i + offset}`, codename: `c${i + offset}` } }));

beforeEach(() => {
  enabled.mockReset(); enabled.mockResolvedValue(true);
  queries.length = 0; state.data = []; state.error = null; rowsRef.rows = mkRows(3);
  lb.fn = vi.fn(async () => rowsRef.rows);
});

describe("/api/v1/leaderboard integrity feed", () => {
  it("flag off: no query and no integrity fields", async () => {
    enabled.mockResolvedValue(false);
    const body = await (await GET(req())).json();
    expect(queries).toHaveLength(0);
    expect(body.entries[0]).not.toHaveProperty("integrity_window");
  });

  it("flag on: bounded to the response ids, marks attached, order unchanged", async () => {
    state.data = [{ operator_id: "id1", integrity: block("30d", 3) }];
    const body = await (await GET(req())).json();
    expect(queries).toHaveLength(1);
    expect(queries[0].ids).toEqual(["id0", "id1", "id2"]);
    expect(body.entries.map((e: { codename: string }) => e.codename)).toEqual(["c0", "c1", "c2"]);
    expect(body.entries[1]).toMatchObject({ integrity_window: "30d", integrity_flags: 3 });
    expect(body.entries[0]).not.toHaveProperty("integrity_window");
  });

  it("a lazy page request passes its own limit to getLeaderboard and marks exactly the returned ids", async () => {
    rowsRef.rows = mkRows(3, 25);
    state.data = [{ operator_id: "id26", integrity: block("7d", 0) }];
    const body = await (await GET(req("?limit=3&window=7d&mode=all"))).json();
    expect(lb.fn).toHaveBeenCalledTimes(1);
    expect(lb.fn.mock.calls[0][0]).toMatchObject({ limit: 3, window: "7d", operatorTotal: true });
    expect(queries[0].ids).toEqual(["id25", "id26", "id27"]);
    expect(body.entries[1].integrity_window).toBe("7d");
  });

  it("every mark query failing sends no-store; a healthy response keeps the normal cache header", async () => {
    state.error = { message: "x" };
    expect((await GET(req())).headers.get("Cache-Control")).toBe("no-store");
    state.error = null;
    expect((await GET(req())).headers.get("Cache-Control")).toBe("public");
  });

  it("source_agreement not run: no mark", async () => {
    state.data = [{ operator_id: "id0", integrity: block("7d", null) }];
    const body = await (await GET(req())).json();
    expect(body.entries[0]).not.toHaveProperty("integrity_window");
  });

  it("query error: no marks, response still served", async () => {
    state.error = { message: "x" };
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).entries[0]).not.toHaveProperty("integrity_window");
  });
});

describe("/api/live-board payload", () => {
  const liveReq = () => new NextRequest("http://localhost/api/live-board?window=7d");
  it("never serializes oid (flag on or off) and attaches marks only when on", async () => {
    state.data = [{ operator_id: "id1", integrity: block("30d", 1) }];
    const on = await (await LIVE_GET(liveReq())).text();
    expect(on).not.toContain('"oid"');
    expect(on).toContain('"integrityWindow":"30d"');
    enabled.mockResolvedValue(false);
    queries.length = 0;
    const off = await (await LIVE_GET(liveReq())).text();
    expect(off).not.toContain('"oid"');
    expect(queries).toHaveLength(0);
  });
});
