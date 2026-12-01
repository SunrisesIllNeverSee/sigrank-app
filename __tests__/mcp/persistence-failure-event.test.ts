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

import { recordMcpCall, classifyInsertError } from "@/lib/exchange/mcp-observability";

const rec = { server_id: "sigrank", transport: "remote_mcp", operation: "tools_call", result: "success" } as const;
const events = () => h.capture.mock.calls.map((c) => c[1]);

describe("insert-failure observability", () => {
  beforeEach(() => {
    h.capture.mockClear();
    h.result.error = null;
    h.throwOn = false;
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
      error_class: "check_violation", $process_person_profile: false,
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

  it("classifies common errors", () => {
    expect(classifyInsertError({ code: "42501", message: "x" })).toBe("permission");
    expect(classifyInsertError({ message: "TypeError: fetch failed" })).toBe("network");
    expect(classifyInsertError({ message: "Invalid API key" })).toBe("auth");
    expect(classifyInsertError({ code: "42P01", message: "x" })).toBe("missing_relation");
    expect(classifyInsertError(null)).toBe("unknown");
  });
});
