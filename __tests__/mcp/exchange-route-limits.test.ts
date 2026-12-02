// @vitest-environment node
/**
 * R01 M2 / m3 on the Exchange route: batch cap, per-IP rate limit (a batch of N
 * is charged N slots), and the trusted client IP used for ip_hash.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  record: vi.fn(async (_r: Record<string, unknown>) => {}),
  limit: vi.fn(async (_d: string[], cfg: { max: number }) => ({ ok: true, retryAfter: 0, limit: cfg.max, remaining: 1, reset: 60 })),
  hash: vi.fn((ip: string | null | undefined) => (ip ? `h:${ip}` : undefined)),
}));

vi.mock("@/lib/exchange/mcp-observability", async (orig) => ({
  ...(await orig<typeof import("@/lib/exchange/mcp-observability")>()),
  recordMcpCall: h.record,
  hashIp: h.hash,
}));
vi.mock("@/lib/infra/distributed-rate-limit", () => ({ checkDistributedRateLimit: h.limit }));

delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

import { POST } from "@/app/api/exchange/mcp/route";
const MAX_BATCH_LENGTH = 10; // mirrors the non-exported route constant (Next.js route files may export handlers only)

const call = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("https://signalaf.com/api/exchange/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-03-26", ...headers },
    body: JSON.stringify(body),
  });
const batchOf = (n: number) => Array.from({ length: n }, (_, i) => ({ jsonrpc: "2.0", id: i + 1, method: "ping" }));

beforeEach(() => { h.record.mockClear(); h.limit.mockClear(); h.hash.mockClear(); });

describe("M2: batch cap", () => {
  it("an 11-element batch is rejected with 400 -32600 before the SDK", async () => {
    expect(MAX_BATCH_LENGTH).toBe(10);
    const res = await POST(call(batchOf(11)));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe(-32600);
    // Correction item 5: a pre-handler rejection, through the dedicated rejection path (never a call row).
    expect(h.record.mock.calls.map((c) => c[0])).toEqual([expect.objectContaining({
      operation: "invalid_request", result: "invalid_request", error_code: "batch_too_large",
      metadata: expect.objectContaining({ rejection: true, http_status: 400, route: "/api/exchange/mcp" }),
    })]);
  });
  it("a 10-element batch is still served on 2025-03-26", async () => {
    const res = await POST(call(batchOf(10)));
    expect(res.status).toBe(200);
  });
  it("a batch of N is charged N rate-limit slots", async () => {
    await (await POST(call(batchOf(5)))).text();
    expect(h.limit).toHaveBeenCalledTimes(5);
    expect(h.limit.mock.calls.every((c) => c[0][1] === "exchange")).toBe(true);
  });
});

describe("M2: per-IP route rate limit", () => {
  it("returns 429 with Retry-After once the limiter denies, before the body is processed", async () => {
    h.limit.mockResolvedValueOnce({ ok: false, retryAfter: 30, limit: 120, remaining: 0, reset: 30 });
    const res = await POST(call({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
    expect((await res.json()).error.code).toBe(-32029);
    // With FIX-06 rejection telemetry merged, a 429 writes exactly one bounded
    // rejection row (never a call row); the body is still never processed.
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(h.record.mock.calls[0][0]).toMatchObject({ result: "rate_limited", error_code: "rate_limited", metadata: { rejection: true } });
  });
  it("a batch that exhausts the budget part-way is answered 429", async () => {
    h.limit
      .mockResolvedValueOnce({ ok: true, retryAfter: 0, limit: 120, remaining: 1, reset: 60 })
      .mockResolvedValueOnce({ ok: false, retryAfter: 10, limit: 120, remaining: 0, reset: 10 });
    const res = await POST(call(batchOf(5)));
    expect(res.status).toBe(429);
  });
});

describe("m3: ip_hash uses the trusted client IP", () => {
  it("prefers x-real-ip over a client-supplied first x-forwarded-for entry", async () => {
    await (await POST(call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
      { "x-real-ip": "198.51.100.7", "x-forwarded-for": "203.0.113.99, 198.51.100.7" }))).text();
    const ips = h.hash.mock.calls.map((c) => c[0]);
    expect(ips.length).toBeGreaterThan(0);
    expect(ips.every((ip) => ip === "198.51.100.7")).toBe(true);
  });
});
