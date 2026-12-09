import { describe, it, expect, vi, beforeEach } from "vitest";

const { rpc, service, bump } = vi.hoisted(() => ({
  rpc: vi.fn(),
  service: { client: null as unknown },
  bump: vi.fn(async () => undefined),
}));

vi.mock("@/lib/infra/route-rate-limit", () => ({ enforceRouteLimit: async () => null }));
vi.mock("@/lib/board/queries", () => ({ bumpComparisonsRan: bump }));
vi.mock("@/lib/infra/supabase/server", () => ({ getSupabaseService: () => service.client }));

import { POST } from "@/app/api/v1/stats/compare-bump/route";
import { compareRequestIdentity } from "@/lib/infra/compare-idempotency";
import type { NextRequest } from "next/server";

const KEY = "0123456789abcdef0123";
const req = (headers: Record<string, string> = {}, body = "") =>
  new Request("https://signalaf.com/api/v1/stats/compare-bump", { method: "POST", headers, body: body || undefined }) as unknown as NextRequest;

beforeEach(() => {
  rpc.mockReset();
  bump.mockClear();
  service.client = { rpc };
});

describe("compare-bump idempotency", () => {
  it("unkeyed requests keep the original behavior and never call the RPC", async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("idempotency-replayed")).toBeNull();
    expect(bump).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("unkeyed requests do not depend on the service client or the RPC existing", async () => {
    service.client = null;
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(bump).toHaveBeenCalledTimes(1);
  });

  it("keyed created: 200, replayed false, hashes only go to the RPC", async () => {
    rpc.mockResolvedValue({ data: "created", error: null });
    const res = await POST(req({ "idempotency-key": KEY }, "{}"));
    expect(res.status).toBe(200);
    expect(res.headers.get("idempotency-replayed")).toBe("false");
    expect(bump).not.toHaveBeenCalled();
    const [name, args] = rpc.mock.calls[0];
    expect(name).toBe("increment_compare_idempotently");
    expect(args.p_key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(args.p_request_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(args)).not.toContain(KEY);
  });

  it("keyed replayed: same 200 body with Idempotency-Replayed true", async () => {
    rpc.mockResolvedValue({ data: "replayed", error: null });
    const res = await POST(req({ "idempotency-key": KEY }, "{}"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("idempotency-replayed")).toBe("true");
    expect(bump).not.toHaveBeenCalled();
  });

  it("keyed conflict: 409", async () => {
    rpc.mockResolvedValue({ data: "conflict", error: null });
    const res = await POST(req({ "idempotency-key": KEY }, "{\"a\":1}"));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "idempotency_conflict" });
  });

  it("keyed with the RPC missing (migration not applied): 503 with Retry-After, never an unguarded bump", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "function not found" } });
    const res = await POST(req({ "idempotency-key": KEY }));
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(bump).not.toHaveBeenCalled();
  });

  it("keyed with no service client or a thrown RPC: 503", async () => {
    service.client = null;
    expect((await POST(req({ "idempotency-key": KEY }))).status).toBe(503);
    service.client = { rpc: () => { throw new Error("boom"); } };
    expect((await POST(req({ "idempotency-key": KEY }))).status).toBe(503);
    expect(bump).not.toHaveBeenCalled();
  });

  it("malformed key: 400; oversized body: 413; neither reaches the RPC", async () => {
    expect((await POST(req({ "idempotency-key": "short" }))).status).toBe(400);
    expect((await POST(req({ "idempotency-key": KEY }, "x".repeat(9000)))).status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("identity is stable per key+body and differs when either changes", () => {
    const a = compareRequestIdentity(KEY, "a")!;
    expect(compareRequestIdentity(KEY, "a")).toEqual(a);
    expect(compareRequestIdentity(KEY, "b")!.requestHash).not.toBe(a.requestHash);
    expect(compareRequestIdentity(KEY + "x", "a")!.keyHash).not.toBe(a.keyHash);
  });
});
