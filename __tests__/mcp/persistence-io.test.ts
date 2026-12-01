// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  send: vi.fn(async (..._a: unknown[]): Promise<{ error: unknown }> => ({ error: null })),
  capture: vi.fn(async (..._a: unknown[]) => {}),
}));
vi.mock("resend", () => ({ Resend: class { emails = { send: h.send }; } }));
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: h.capture }));

import { buildHogql, countSupabaseRows, deliverAlert, fetchPostHogCounts, POSTHOG_ROW_LIMIT } from "@/lib/exchange/mcp-persistence-io";

const ok = (results: unknown) => vi.fn(async () => new Response(JSON.stringify({ results }), { status: 200 })) as unknown as typeof fetch;

describe("fetchPostHogCounts / HogQL", () => {
  beforeEach(() => {
    process.env.POSTHOG_PERSONAL_API_KEY = "k";
    process.env.POSTHOG_PROJECT_ID = "123";
  });

  it("query is bounded and explicit: ORDER BY, LIMIT, production hosts only, monitored servers only, no client_unconfigured", () => {
    const q = buildHogql(0, 3_600_000);
    expect(q).toContain(`LIMIT ${POSTHOG_ROW_LIMIT}`);
    expect(q).toMatch(/ORDER BY hr ASC, server_id ASC, event ASC/);
    expect(q).toContain("'signalaf.com'");
    expect(q).not.toContain("preview");
    expect(q).toContain("!= 'client_unconfigured'");
    expect(q).toContain("IN ('sigrank', 'contribution-exchange')");
    expect(q).toMatch(/>= 0 AND toUnixTimestamp\(timestamp\) < 3600/);
  });

  it("parses grouped rows into per-server hourly maps", async () => {
    const f = ok([["exchange_mcp_call", "sigrank", 10, 6], ["mcp_persistence_insert_failed", "sigrank", 10, 2]]);
    const r = await fetchPostHogCounts(0, 1, f);
    expect(r!.calls.get(`sigrank:${10 * 3_600_000}`)).toBe(6);
    expect(r!.failures.get(`sigrank:${10 * 3_600_000}`)).toBe(2);
  });

  it("a result that reaches the row limit is truncation, not zeros: returns null", async () => {
    const rows = Array.from({ length: POSTHOG_ROW_LIMIT }, (_, i) => ["exchange_mcp_call", "sigrank", i, 1]);
    expect(await fetchPostHogCounts(0, 1, ok(rows))).toBeNull();
  });

  it("malformed rows, HTTP errors, thrown fetch and missing config all return null", async () => {
    expect(await fetchPostHogCounts(0, 1, ok([["exchange_mcp_call", "sigrank", "x", 1]]))).toBeNull();
    expect(await fetchPostHogCounts(0, 1, ok([["exchange_mcp_call"]]))).toBeNull();
    expect(await fetchPostHogCounts(0, 1, vi.fn(async () => new Response("no", { status: 500 })) as unknown as typeof fetch)).toBeNull();
    expect(await fetchPostHogCounts(0, 1, vi.fn(async () => { throw new Error("x"); }) as unknown as typeof fetch)).toBeNull();
    delete process.env.POSTHOG_PERSONAL_API_KEY;
    expect(await fetchPostHogCounts(0, 1, ok([]))).toBeNull();
  });

  it("an empty complete result is a true zero (empty maps), not an error", async () => {
    const r = await fetchPostHogCounts(0, 1, ok([]));
    expect(r).not.toBeNull();
    expect(r!.calls.size).toBe(0);
  });
});

describe("countSupabaseRows", () => {
  it("applies the scanner filter and the rejection-row exclusion, and returns null on error", async () => {
    const ors: string[] = [];
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "gte", "lt"]) chain[m] = () => chain;
    chain.or = (f: string) => { ors.push(f); return ors.length === 2 ? Promise.resolve({ count: 7, error: null }) : chain; };
    const db = { from: () => chain } as never;
    expect(await countSupabaseRows(db, "sigrank", 0, 1)).toBe(7);
    expect(ors[0]).toContain("operation.not.in.(initialize,tools_list)");
    expect(ors[1]).toContain("metadata->>rejection.neq.true");
    const bad = { from: () => { throw new Error("x"); } } as never;
    expect(await countSupabaseRows(bad, "sigrank", 0, 1)).toBeNull();
  });
});

describe("deliverAlert truthfulness", () => {
  beforeEach(() => { h.send.mockReset(); h.capture.mockReset(); });
  const msg = { kind: "alert" as const, serverId: "sigrank", subject: "s", text: "t", idempotencyKey: "k1" };

  it("no RESEND_API_KEY: email false even though the PostHog mirror ran", async () => {
    delete process.env.RESEND_API_KEY;
    expect(await deliverAlert(msg)).toEqual({ email: false, posthogMirrored: true });
    expect(h.send).not.toHaveBeenCalled();
  });
  it("Resend returns an error: email false", async () => {
    process.env.RESEND_API_KEY = "re_x";
    h.send.mockResolvedValue({ error: { message: "domain not verified" } });
    expect((await deliverAlert(msg)).email).toBe(false);
  });
  it("Resend throws: email false, never throws", async () => {
    process.env.RESEND_API_KEY = "re_x";
    h.send.mockRejectedValue(new Error("network"));
    expect((await deliverAlert(msg)).email).toBe(false);
  });
  it("Resend accepts: email true, idempotency key passed through", async () => {
    process.env.RESEND_API_KEY = "re_x";
    h.send.mockResolvedValue({ error: null });
    expect((await deliverAlert(msg)).email).toBe(true);
    expect(h.send.mock.calls[0][1]).toEqual({ idempotencyKey: "k1" });
  });
  it("mirror:false skips PostHog", async () => {
    delete process.env.RESEND_API_KEY;
    expect(await deliverAlert({ ...msg, mirror: false })).toEqual({ email: false, posthogMirrored: false });
    expect(h.capture).not.toHaveBeenCalled();
  });
});
