// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ capture: vi.fn(async (..._a: unknown[]) => {}) }));
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: h.capture }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }),
}));

import { recordMcpCall, bucketMcpMethod, bucketProtocolVersion } from "@/lib/exchange/mcp-observability";
import { classifyMcpToolResult } from "@/lib/mcp/tool-result";
import { requestHost } from "@/lib/infra/request-host";
import { isProbeCall, isProbeRequest } from "@/lib/mcp/traffic";

describe("MCP analytics host and method properties", () => {
  beforeEach(() => {
    h.capture.mockClear();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  });

  it("requestHost allow-lists hosts and never returns raw unknown values", () => {
    const mk = (o: Record<string, string>) => ({ headers: new Headers(o) });
    expect(requestHost(mk({ host: "SignalAF.com:3000" }))).toBe("signalaf.com");
    expect(requestHost(mk({ host: "analyst.signalaf.com" }))).toBe("analyst.signalaf.com");
    expect(requestHost(mk({ host: "a.dev", "x-forwarded-host": "signalaf.com, b" }))).toBe("signalaf.com");
    expect(requestHost(mk({ host: "sigrank-app-git-x.vercel.app" }))).toBe("preview");
    expect(requestHost(mk({ host: "signalaf.com", "x-forwarded-host": "evil.example" }))).toBe("signalaf.com");
    expect(requestHost(mk({ host: "evil.example" }))).toBe("other");
    expect(requestHost(mk({}))).toBeUndefined();
  });

  it("unknown method names are bucketed as other for PostHog", async () => {
    expect(bucketMcpMethod("resources/list")).toBe("resources/list");
    expect(bucketMcpMethod("x".repeat(60))).toBe("other");
    await recordMcpCall({
      server_id: "contribution-exchange", transport: "remote_mcp", operation: "unsupported_method",
      result: "error", metadata: { method: "totally/made-up" },
    });
    expect((h.capture.mock.calls[0][2] as Record<string, unknown>).method).toBe("other");
  });

  it("exchange_mcp_call carries host and the real method for unsupported methods", async () => {
    await recordMcpCall({
      server_id: "contribution-exchange", transport: "remote_mcp", operation: "unsupported_method",
      result: "error", host: "signalaf.com", metadata: { method: "resources/list" },
    });
    const [, event, props] = h.capture.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(event).toBe("exchange_mcp_call");
    expect(props).toMatchObject({ operation: "unsupported_method", host: "signalaf.com", method: "resources/list" });
  });

  it("host and method are null when absent", async () => {
    await recordMcpCall({ server_id: "sigrank", transport: "remote_mcp", operation: "tools_call", tool_name: "rank_paste", result: "success" });
    const props = h.capture.mock.calls[0][2] as Record<string, unknown>;
    expect(props).toMatchObject({ operation: "tools_call", host: null, method: null });
  });

  it("tags user-agent probes and keeps unknown tool names and raw user agents out of PostHog", async () => {
    await recordMcpCall({ server_id: "contribution-exchange", transport: "remote_mcp",
      operation: "tools_call", result: "error", tool_name: "__mcp_index_nonexistent__",
      known_tool: false, user_agent: "mcp-index/0.1 (private marker)", protocol_version: "unexpected secret" });
    const props = h.capture.mock.calls[0][2] as Record<string, unknown>;
    expect(props).toMatchObject({ sigrank_traffic: "probe", is_probe: true, tool_name: "unknown_tool", mcp_tool_known: false, protocol_version: "other", $process_person_profile: false });
    expect(JSON.stringify(props)).not.toContain("private marker");
    expect(JSON.stringify(props)).not.toContain("unexpected secret");
  });

  it("does not equate unknown tools with probes and filters known scanner discovery", async () => {
    await recordMcpCall({ server_id: "contribution-exchange", transport: "remote_mcp",
      operation: "initialize", result: "success", user_agent: "mcp-index/0.1" });
    expect(h.capture).not.toHaveBeenCalled();
    await recordMcpCall({ server_id: "contribution-exchange", transport: "remote_mcp",
      operation: "tools_call", result: "error", tool_name: "typo", known_tool: false, user_agent: "claude-code/2" });
    expect(h.capture.mock.calls[0][2]).toMatchObject({ sigrank_traffic: "client", is_probe: false, mcp_tool_known: false });
  });

  it("keeps MCP error codes and business outcomes distinct, with finite buckets", () => {
    const response = (data: object, isError = false) => ({ isError, content: [{ type: "text", text: JSON.stringify(data) }] });
    expect(classifyMcpToolResult(response({ code: "invalid_arguments" }, true))).toEqual({ result: "error", error_code: "invalid_arguments" });
    expect(classifyMcpToolResult(response({ code: "secret string" }, true))).toEqual({ result: "error", error_code: "tool_error" });
    expect(classifyMcpToolResult(response({ outcome: "not_found" }))).toEqual({ result: "success", tool_outcome: "not_found" });
    expect(classifyMcpToolResult(response({ outcome: "created" }))).toEqual({ result: "success", tool_outcome: "created" });
    expect(classifyMcpToolResult(response({ outcome: "private payload" }))).toEqual({ result: "success" });
    expect(bucketProtocolVersion("2025-11-25")).toBe("2025-11-25");
    expect(bucketProtocolVersion(null)).toBe("unspecified");
  });
});

describe("MCP probe classification coverage", () => {
  beforeEach(() => {
    h.capture.mockClear();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  });

  it("legacy scanner names (drift, audit, hubspot, beat) keep initialize/tools_list out of PostHog", async () => {
    for (const name of ["drift-monitor", "acme-audit", "hubspot-mcp-check", "heartbeat-client"]) {
      for (const operation of ["initialize", "tools_list"] as const) {
        await recordMcpCall({ server_id: "sigrank", transport: "remote_mcp", operation, result: "success", client_name: name });
      }
    }
    expect(h.capture).not.toHaveBeenCalled();
  });

  it("a broad word in the raw user-agent alone does not make a real client a probe", async () => {
    await recordMcpCall({ server_id: "sigrank", transport: "remote_mcp", operation: "initialize", result: "success",
      client_name: "neutral-client", user_agent: "some-agent-registry-client/1.0" });
    expect(h.capture).toHaveBeenCalledTimes(1);
    const props = h.capture.mock.calls[0][2] as Record<string, unknown>;
    expect(props).toMatchObject({ is_probe: false, sigrank_traffic: "client" });
  });

  it("explicit scanner user-agents are still probes", async () => {
    await recordMcpCall({ server_id: "sigrank", transport: "remote_mcp", operation: "initialize", result: "success",
      client_name: "neutral-client", user_agent: "SealKeeperBot/1.0" });
    expect(h.capture).not.toHaveBeenCalled();
  });

  it("probe-named tools stay is_probe, including unanchored variants", () => {
    for (const t of ["authprobe", "nonexistent_tool", "probe_x", "__mcp_index_nonexistent__"]) {
      expect(isProbeRequest("claude-code", "x", t), t).toBe(true);
      expect(isProbeCall("claude-code", "x", t), t).toBe(true);
    }
    expect(isProbeCall("claude-code", "x", "rank_paste")).toBe(false);
  });

  it("tool_name reaches PostHog only when the tool is known", async () => {
    await recordMcpCall({ server_id: "sigrank", transport: "remote_mcp", operation: "tools_call", result: "success",
      tool_name: "rank_paste", known_tool: true });
    await recordMcpCall({ server_id: "sigrank", transport: "remote_mcp", operation: "tools_call", result: "error",
      tool_name: "secret-looking-name" });
    expect((h.capture.mock.calls[0][2] as Record<string, unknown>).tool_name).toBe("rank_paste");
    expect((h.capture.mock.calls[1][2] as Record<string, unknown>).tool_name).toBe("unknown_tool");
  });
});
