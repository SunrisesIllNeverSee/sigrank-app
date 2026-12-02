// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  capture: vi.fn(async (..._a: unknown[]) => {}),
  result: { error: null as null | { message: string; code?: string } },
  throwOn: false,
}));
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: h.capture }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => ({
      insert: async () => {
        if (h.throwOn) throw new Error("boom secret-value");
        return h.result;
      },
    }),
  }),
}));

import { recordMcpCall, classifyInsertError, resetInsertFailureSampler, INSERT_FAILURE_SAMPLE_MS } from "@/lib/exchange/mcp-observability";

const rec = { server_id: "sigrank", transport: "remote_mcp", operation: "tools_call", result: "success" } as const;
const events = () => h.capture.mock.calls.map((c) => c[1]);

describe("insert-failure observability", () => {
  beforeEach(() => {
    h.capture.mockClear();
    h.result.error = null;
    h.throwOn = false;
    resetInsertFailureSampler();
    vi.useRealTimers();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("successful insert emits no failure event", async () => {
    await recordMcpCall({ ...rec });
    expect(events()).toEqual(["exchange_mcp_call"]);
  });

  it("failed insert emits a payload-free failure event and still emits exchange_mcp_call", async () => {
    h.result.error = { message: "new row violates check constraint secret_detail", code: "23514" };
    await recordMcpCall({ ...rec, tool_name: "x", agent_identity: "actor_1" });
    expect(events()).toEqual(["mcp_persistence_insert_failed", "exchange_mcp_call"]);
    const [distinct, , props] = h.capture.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(distinct).toBe("mcp-persistence");
    expect(props).toEqual({
      server_id: "sigrank", operation: "tools_call", transport: "remote_mcp",
      error_class: "check_violation", host: null, suppressed_since_last: 0, $process_person_profile: false,
    });
    expect(JSON.stringify(props)).not.toContain("secret_detail");
    expect(JSON.stringify(props)).not.toContain("actor_1");
  });

  it("a thrown error is classified as exception without leaking the message", async () => {
    h.throwOn = true;
    await recordMcpCall({ ...rec });
    const props = h.capture.mock.calls[0][2] as Record<string, unknown>;
    expect(h.capture.mock.calls[0][1]).toBe("mcp_persistence_insert_failed");
    expect(props.error_class).toBe("exception");
    expect(JSON.stringify(props)).not.toContain("secret-value");
  });

  it("failure events are sampled per instance and carry the suppressed count", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    h.result.error = { message: "x", code: "23514" };
    for (let i = 0; i < 50; i++) await recordMcpCall({ ...rec });
    const failEvents = () => h.capture.mock.calls.filter((c) => c[1] === "mcp_persistence_insert_failed");
    expect(failEvents()).toHaveLength(1); // 49 suppressed
    vi.setSystemTime(new Date(Date.now() + INSERT_FAILURE_SAMPLE_MS + 1));
    await recordMcpCall({ ...rec });
    expect(failEvents()).toHaveLength(2);
    expect((failEvents()[1][2] as Record<string, unknown>).suppressed_since_last).toBe(49);
    // exchange_mcp_call is NOT sampled: every call still reaches PostHog.
    expect(h.capture.mock.calls.filter((c) => c[1] === "exchange_mcp_call")).toHaveLength(51);
  });

  it("sampling is per server: a SigRank failure burst does not hide the first Exchange failure", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    h.result.error = { message: "x", code: "23514" };
    for (let i = 0; i < 5; i++) await recordMcpCall({ ...rec });
    await recordMcpCall({ ...rec, server_id: "contribution-exchange" });
    const servers = h.capture.mock.calls
      .filter((c) => c[1] === "mcp_persistence_insert_failed")
      .map((c) => (c[2] as Record<string, unknown>).server_id);
    expect(servers).toEqual(["sigrank", "contribution-exchange"]);
  });

  it("client_unconfigured is reported only on production deployments", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    vi.resetModules();
    const fresh = await import("@/lib/exchange/mcp-observability");
    fresh.resetInsertFailureSampler();
    vi.stubEnv("VERCEL_ENV", "preview");
    await fresh.recordMcpCall({ ...rec });
    expect(events()).toEqual([]);
    vi.stubEnv("VERCEL_ENV", "production");
    await fresh.recordMcpCall({ ...rec, host: "signalaf.com" });
    expect(events()).toEqual(["mcp_persistence_insert_failed"]);
    expect((h.capture.mock.calls[0][2] as Record<string, unknown>)).toMatchObject({ error_class: "client_unconfigured", host: "signalaf.com" });
    vi.unstubAllEnvs();
  });

  it("classifies common errors", () => {
    expect(classifyInsertError({ code: "42501", message: "x" })).toBe("permission");
    expect(classifyInsertError({ message: "TypeError: fetch failed" })).toBe("network");
    expect(classifyInsertError({ message: "Invalid API key" })).toBe("auth");
    expect(classifyInsertError({ code: "42P01", message: "x" })).toBe("missing_relation");
    expect(classifyInsertError(null)).toBe("unknown");
  });
});
