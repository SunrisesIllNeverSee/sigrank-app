// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  capture: vi.fn(async (..._a: unknown[]) => {}),
  inserts: [] as Record<string, unknown>[],
}));
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: h.capture }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: () => ({ insert: async (p: Record<string, unknown>) => { h.inserts.push(p); return { error: null }; } }) }),
}));

import {
  attributeClient, bucketClientVersion, bucketProtocolRevision, classifyUserAgent,
  CLIENT_FAMILIES, UA_FAMILIES, TRAFFIC_CLASSES, ATTRIBUTION_CONFIDENCE,
} from "@/lib/mcp/client-attribution";
import { recordMcpCall } from "@/lib/exchange/mcp-observability";
import { mcpAnalyticsOptions } from "@/lib/mcp/analytics";

const ok = { result: "success" };

describe("attributeClient table", () => {
  const rows: Array<[string, Parameters<typeof attributeClient>[0], Partial<ReturnType<typeof attributeClient>>]> = [
    ["claude-ai clientInfo + Claude-User UA agree", { clientInfo: { name: "claude-ai", version: "0.1.0" }, userAgent: "Claude-User/1.0 (Anthropic MCP client)", ...ok }, { client_family: "claude_ai", client_version_bucket: "0.1", ua_family: "claude", attribution_confidence: "high", traffic_class: "client" }],
    ["claude-code", { clientInfo: { name: "claude-code", version: "2.0.5" }, userAgent: "claude-code/2.0.5 (cli)", ...ok }, { client_family: "claude_code", client_version_bucket: "2.0", attribution_confidence: "high" }],
    ["openai-mcp UA only", { userAgent: "openai-mcp/1.0.0", ...ok }, { client_family: "chatgpt", ua_family: "openai", attribution_confidence: "medium", client_version_bucket: "unknown" }],
    ["codex clientInfo only", { clientInfo: { name: "codex-mcp-client", version: "0.46.0" }, ...ok }, { client_family: "codex", ua_family: "none", attribution_confidence: "medium", client_version_bucket: "0.46" }],
    ["cursor", { clientInfo: { name: "cursor-vscode", version: "1.0.0" }, userAgent: "node", ...ok }, { client_family: "cursor", attribution_confidence: "medium", ua_family: "node" }],
    ["inspector", { clientInfo: { name: "mcp-inspector", version: "0.16.1" }, userAgent: "node", ...ok }, { client_family: "mcp_inspector" }],
    ["python sdk name", { clientInfo: { name: "mcp", version: "1.2.0" }, userAgent: "python-httpx/0.27.0", ...ok }, { client_family: "python_sdk", ua_family: "python", attribution_confidence: "medium" }],
    ["curl", { userAgent: "curl/8.4.0", ...ok }, { client_family: "curl", ua_family: "curl", attribution_confidence: "medium" }],
    ["browser", { userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/120 Safari/537.36", ...ok }, { client_family: "browser", ua_family: "browser" }],
    ["go http", { userAgent: "Go-http-client/2.0", ...ok }, { client_family: "http_library", ua_family: "go" }],
    ["glama probe", { userAgent: "Glama MCP Scanner/1.0", ...ok }, { client_family: "glama", traffic_class: "probe" }],
    ["uptime monitor", { userAgent: "UptimeRobot/2.0", ...ok }, { client_family: "uptime_monitor", traffic_class: "probe" }],
    ["pulsemcp", { userAgent: "PulseMCP/1.0", ...ok }, { client_family: "pulsemcp", traffic_class: "probe" }],
    ["existing probe flag wins", { userAgent: "curl/8", isProbe: true, ...ok }, { traffic_class: "probe" }],
    ["client error stays client_error", { userAgent: "claude-code/2.0.5", result: "error" }, { client_family: "claude_code", traffic_class: "client_error" }],
    ["no signals at all", { result: "error" }, { client_family: "unknown", attribution_confidence: "none", traffic_class: "unknown", ua_family: "none", protocol_revision: "unspecified" }],
    ["unrecognised UA kept unknown", { userAgent: "totally-novel-agent/9", ...ok }, { client_family: "unknown", ua_family: "other", attribution_confidence: "low", traffic_class: "unknown" }],
    ["conflicting specific claims are not guessed", { clientInfo: { name: "claude-ai", version: "1" }, userAgent: "openai-mcp/1.0", ...ok }, { client_family: "unknown", attribution_confidence: "low" }],
    ["mcp-client-name header used", { headerClientName: "claude-code", headerClientVersion: "1.9.3", ...ok }, { client_family: "claude_code", client_version_bucket: "1.9" }],
    ["protocol revision known", { userAgent: "curl/8", protocolVersion: "2025-06-18", ...ok }, { protocol_revision: "2025-06-18" }],
    ["protocol revision garbage", { userAgent: "curl/8", protocolVersion: "<script>", ...ok }, { protocol_revision: "other" }],
  ];
  it.each(rows)("%s", (_n, input, expected) => {
    expect(attributeClient(input)).toMatchObject(expected);
  });

  it("every output is inside the fixed sets, even for hostile or oversized input", () => {
    const evil = "A".repeat(100_000);
    const inputs: Array<Parameters<typeof attributeClient>[0]> = [
      { clientInfo: { name: evil, version: evil }, userAgent: evil, headerClientName: evil, headerClientVersion: evil, protocolVersion: evil, result: "error" },
      { clientInfo: { name: { x: 1 }, version: ["1"] }, userAgent: "'; DROP TABLE x;--", protocolVersion: { a: 1 } },
      { clientInfo: "claude-ai", userAgent: "\u0000‮<img onerror=1>" },
      { clientInfo: null, userAgent: null, headerClientName: null },
      { clientInfo: [], userAgent: "claude-code".repeat(5000) + " secret-token-abc123" },
    ];
    for (const input of inputs) {
      const out = attributeClient(input);
      expect(CLIENT_FAMILIES).toContain(out.client_family);
      expect(UA_FAMILIES).toContain(out.ua_family);
      expect(TRAFFIC_CLASSES).toContain(out.traffic_class);
      expect(ATTRIBUTION_CONFIDENCE).toContain(out.attribution_confidence);
      expect(out.client_version_bucket).toMatch(/^(unknown|\d{1,3}(\.\d{1,3})?)$/);
      expect(out.protocol_revision).toMatch(/^(unspecified|other|\d{4}-\d{2}-\d{2})$/);
      expect(JSON.stringify(out).length).toBeLessThan(300);
      expect(JSON.stringify(out)).not.toMatch(/AAAA|secret-token|DROP|onerror/);
    }
  });

  it("buckets versions to major[.minor] and rejects dates, hashes and junk", () => {
    expect(bucketClientVersion("2.0.5")).toBe("2.0");
    expect(bucketClientVersion("v1.12.3-beta.1")).toBe("1.12");
    expect(bucketClientVersion("7")).toBe("7");
    for (const bad of ["2025-03-26", "abc1234", "", "1".repeat(50), null, 12, "1.2.3.4.5x", "x1.0"]) {
      const b = bucketClientVersion(bad);
      expect(b === "unknown" || /^\d+(\.\d+)?$/.test(b)).toBe(true);
    }
    expect(bucketClientVersion("2025-03-26")).toBe("unknown");
    expect(bucketClientVersion("abc1234")).toBe("unknown");
  });

  it("protocol revisions are an allow-list", () => {
    expect(bucketProtocolRevision(undefined)).toBe("unspecified");
    expect(bucketProtocolRevision("2025-11-25")).toBe("2025-11-25");
    expect(bucketProtocolRevision("1999-01-01")).toBe("other");
  });

  it("classifyUserAgent never returns the raw UA", () => {
    expect(JSON.stringify(classifyUserAgent("Mozilla/5.0 secret-id-777"))).not.toContain("secret-id-777");
  });
});

describe("recordMcpCall carries attribution and never raw UA or IP", () => {
  beforeEach(() => {
    h.capture.mockClear();
    h.inserts.length = 0;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  });

  it("writes the same fields to Supabase metadata and PostHog", async () => {
    const ua = "claude-code/2.0.5 (cli) private-ua-marker";
    await recordMcpCall({
      server_id: "contribution-exchange", transport: "remote_mcp", operation: "initialize", result: "success",
      user_agent: ua, client_info: { name: "claude-code", version: "2.0.5" }, protocol_version: "2025-06-18",
      ip_hash: "abcdef0123456789",
    });
    const expected = { client_family: "claude_code", client_version_bucket: "2.0", ua_family: "claude", protocol_revision: "2025-06-18", traffic_class: "client", attribution_confidence: "high" };
    expect(h.inserts[0].metadata).toMatchObject(expected);
    expect(h.capture.mock.calls[0][2]).toMatchObject(expected);
    const all = JSON.stringify([h.inserts[0], h.capture.mock.calls[0]]);
    expect(all).not.toContain("private-ua-marker");
    expect(all).not.toContain("2.0.5 (cli)");
  });

  it("non-initialize calls attribute from UA only (no stored clientInfo)", async () => {
    await recordMcpCall({ server_id: "sigrank", transport: "remote_mcp", operation: "tools_call", tool_name: "x", known_tool: true, result: "error", user_agent: "claude-code/2.0.5" });
    expect(h.inserts[0].metadata).toMatchObject({ client_family: "claude_code", attribution_confidence: "medium", traffic_class: "client_error", client_version_bucket: "unknown" });
  });

  it("probe discovery rows still get attribution in Supabase even when PostHog is skipped", async () => {
    await recordMcpCall({ server_id: "contribution-exchange", transport: "remote_mcp", operation: "tools_list", result: "success", user_agent: "Glama MCP Scanner/1.0" });
    expect(h.inserts[0].metadata).toMatchObject({ client_family: "glama", traffic_class: "probe" });
    expect(h.capture).not.toHaveBeenCalled();
  });
});

describe("PostHog $mcp_* events (SigRank + Analyst)", () => {
  it("stamps attribution and removes the raw user agent and keeps no IP", () => {
    const opts = mcpAnalyticsOptions(["t"]);
    const ev = opts.beforeSend!({
      event: "$mcp_initialize",
      properties: {
        $mcp_client_name: "claude-ai", $mcp_client_version: "0.1.0",
        $mcp_client_user_agent: "Claude-User/1.0 (Anthropic MCP client) raw-ua-marker",
        $mcp_protocol_version: "2025-06-18",
      },
    } as never) as { properties: Record<string, unknown> };
    expect(ev.properties).toMatchObject({ client_family: "claude_ai", ua_family: "claude", attribution_confidence: "high", protocol_revision: "2025-06-18", client_version_bucket: "0.1", traffic_class: "client" });
    expect(JSON.stringify(ev.properties)).not.toContain("raw-ua-marker");
    expect(ev.properties.$mcp_client_user_agent).toBeUndefined();
  });

  it("marks errored tool calls client_error, probes probe, and no signal unknown", () => {
    const opts = mcpAnalyticsOptions(["t"]);
    const run = (props: Record<string, unknown>, event = "$mcp_tool_call") =>
      (opts.beforeSend!({ event, properties: props } as never) as { properties: Record<string, unknown> }).properties;
    expect(run({ $mcp_client_name: "claude-code", $mcp_tool_name: "t", $mcp_is_error: true }).traffic_class).toBe("client_error");
    expect(run({ $mcp_client_user_agent: "UptimeRobot/2.0", $mcp_tool_name: "t" }).traffic_class).toBe("probe");
    expect(run({ $mcp_tool_name: "t" }).traffic_class).toBe("unknown");
  });
});
