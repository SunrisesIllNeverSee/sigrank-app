import { describe, it, expect, vi, beforeEach } from "vitest";

const recordMcpCall = vi.fn(async (_r: Record<string, unknown>) => {});
vi.mock("@/lib/exchange/mcp-observability", () => ({
  recordMcpCall: (r: Record<string, unknown>) => recordMcpCall(r),
  hashIp: (ip?: string) => (ip ? `h_${ip.length}` : undefined),
}));
vi.mock("@/lib/infra/request-host", () => ({ requestHost: () => "signalaf.com" }));

import { recordMcpRejection, resetRejectionBudget, DETAIL_PER_KEY, DETAIL_GLOBAL, DETAIL_HOURLY } from "@/lib/mcp/rejection-telemetry";

const req = () =>
  new Request("https://signalaf.com/api/mcp", {
    method: "POST",
    headers: { "x-forwarded-for": "203.0.113.9", "user-agent": "secret-agent/1", "mcp-protocol-version": "2025-06-18", authorization: "Bearer sekrit" },
    body: "raw-body-secret",
  });
const call = (reason: "rate_limited" | "origin_forbidden" = "rate_limited", server: "sigrank" | "analyst" = "sigrank") =>
  recordMcpRejection({ req: req(), server, route: "/api/mcp", status: 429, reason });

describe("recordMcpRejection", () => {
  beforeEach(() => { recordMcpCall.mockClear(); resetRejectionBudget(); vi.useRealTimers(); });

  it("writes a privacy-filtered summary row", async () => {
    await call("origin_forbidden");
    expect(recordMcpCall).toHaveBeenCalledTimes(1);
    const row = recordMcpCall.mock.calls[0][0];
    expect(row).toMatchObject({ server_id: "sigrank", operation: "invalid_request", result: "denied", error_code: "origin_forbidden", ip_hash: "h_11", protocol_version: "2025-06-18", metadata: { rejection: true, route: "/api/mcp", http_status: 429 } });
    const s = JSON.stringify(row);
    for (const leak of ["203.0.113.9", "secret-agent", "sekrit", "raw-body-secret"]) expect(s).not.toContain(leak);
    expect(row).not.toHaveProperty("user_agent");
  });

  it("m6: ip_hash uses the same platform-trusted client IP as the rate limiter (x-real-ip first)", async () => {
    const r = new Request("https://signalaf.com/api/mcp", { method: "POST", headers: { "x-real-ip": "198.51.100.77", "x-forwarded-for": "6.6.6.6, 198.51.100.77" } });
    await recordMcpRejection({ req: r, server: "sigrank", route: "/api/mcp", status: 429, reason: "rate_limited" });
    expect((recordMcpCall.mock.calls[0][0] as { ip_hash: string }).ip_hash).toBe("h_13"); // length of 198.51.100.77, not 6.6.6.6
    recordMcpCall.mockClear(); resetRejectionBudget();
    await recordMcpRejection({ req: new Request("https://signalaf.com/api/mcp"), server: "sigrank", route: "/api/mcp", status: 429, reason: "rate_limited" });
    expect((recordMcpCall.mock.calls[0][0] as { ip_hash?: string }).ip_hash).toBeUndefined(); // no IP: not bucketed as "unknown"
  });

  it("maps rate_limited and analyst server", async () => {
    await call("rate_limited", "analyst");
    expect(recordMcpCall.mock.calls[0][0]).toMatchObject({ server_id: "analyst", result: "rate_limited", error_code: "rate_limited" });
  });

  it("bounds a flood per key and counts the rest", async () => {
    for (let i = 0; i < 500; i++) await call();
    expect(recordMcpCall).toHaveBeenCalledTimes(DETAIL_PER_KEY);
  });

  it("emits one aggregate row with the suppressed count when the window rolls", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    for (let i = 0; i < 105; i++) await call();
    recordMcpCall.mockClear();
    vi.setSystemTime(new Date("2026-12-01T00:01:01Z"));
    await call();
    expect(recordMcpCall).toHaveBeenCalledTimes(2);
    const agg = recordMcpCall.mock.calls[0][0] as { metadata: Record<string, unknown>; ip_hash?: unknown };
    expect(agg.metadata).toMatchObject({ aggregate: true, suppressed_count: 100 });
    expect(agg.ip_hash).toBeUndefined();
  });

  it("caps total detail rows across keys per minute", async () => {
    const reasons = ["rate_limited", "origin_forbidden", "parse_error", "invalid_request", "unsupported_protocol", "body_timeout", "handler_timeout"] as const;
    for (const r of reasons) for (let i = 0; i < DETAIL_PER_KEY; i++) await recordMcpRejection({ req: req(), server: "sigrank", route: "/x", status: 400, reason: r });
    expect(recordMcpCall.mock.calls.length).toBeLessThanOrEqual(DETAIL_GLOBAL);
    expect(DETAIL_HOURLY).toBeGreaterThanOrEqual(DETAIL_GLOBAL);
  });

  it("never throws when the recorder fails", async () => {
    recordMcpCall.mockRejectedValueOnce(new Error("db down"));
    await expect(call()).resolves.toBeUndefined();
  });
});
