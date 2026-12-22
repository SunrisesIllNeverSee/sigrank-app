// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  capture: vi.fn(async (..._a: unknown[]) => {}),
  inserts: [] as Array<Record<string, unknown>>,
}));
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: h.capture }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => { h.inserts.push(row); return { error: null }; } }) }),
}));

import { recordMcpCall } from "@/lib/exchange/mcp-observability";
import { boundClientField } from "@/lib/mcp/client-attribution";
import { mcpAnalyticsOptions } from "@/lib/mcp/analytics";
import { classifyMcpError, MCP_ERROR_CATEGORIES } from "@/lib/mcp/error-category";

const base = { server_id: "sigrank", transport: "remote_mcp", operation: "tools_call", result: "success" } as const;

beforeEach(() => {
  h.capture.mockClear();
  h.inserts.length = 0;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
});

describe("client-controlled strings are bounded before storage/export", () => {
  it("boundClientField clips to 64 chars and restricts the charset", () => {
    expect(boundClientField("a".repeat(8000))).toHaveLength(64);
    expect(boundClientField("claude-code/2.0.5")).toBe("claude-code/2.0.5");
    expect(boundClientField("x<script>\n=sk-live-123;")).toBe("x_script___sk-live-123_");
    expect(boundClientField("   ")).toBeUndefined();
    expect(boundClientField(42)).toBeUndefined();
  });

  it("raw mcp-client-name/version headers never reach Supabase or PostHog unbounded", async () => {
    const huge = "token=sk_live_" + "Z".repeat(8000);
    await recordMcpCall({ ...base, client_name: huge, client_version: huge, known_tool: true, tool_name: "t" });
    const row = h.inserts[0];
    expect((row.client_name as string).length).toBeLessThanOrEqual(64);
    expect((row.client_version as string).length).toBeLessThanOrEqual(64);
    expect(row.client_name as string).not.toMatch(/=/);
    const props = h.capture.mock.calls[0][2] as Record<string, unknown>;
    expect((props.client_name as string).length).toBeLessThanOrEqual(64);
    expect(JSON.stringify([row, props])).not.toContain("Z".repeat(65));
  });

  it("$mcp_client_name / $mcp_client_version on PostHog $mcp_* events are bounded; unusable values are dropped", () => {
    const opts = mcpAnalyticsOptions(["t"]);
    const run = (props: Record<string, unknown>) => (opts.beforeSend!({ event: "$mcp_initialize", properties: props } as never) as { properties: Record<string, unknown> }).properties;
    const p = run({ $mcp_client_name: "n".repeat(500) + "\u0000<b>", $mcp_client_version: "1.2.3" });
    expect((p.$mcp_client_name as string).length).toBe(64);
    expect(p.$mcp_client_version).toBe("1.2.3");
    const q = run({ $mcp_client_name: "claude-ai", $mcp_client_version: "   " });
    expect(q.$mcp_client_version).toBeUndefined();
  });
});

describe("rejection rows are not calls", () => {
  const rejection = { ...base, operation: "invalid_request", result: "rate_limited", error_code: "rate_limited", host: "signalaf.com" } as const;

  it("Supabase row is labelled sigrank_traffic 'rejected' (never 'client')", async () => {
    await recordMcpCall({ ...rejection, metadata: { rejection: true, route: "/api/mcp", http_status: 429 } });
    expect(h.inserts[0].metadata).toMatchObject({ rejection: true, sigrank_traffic: "rejected" });
  });

  it("PostHog gets mcp_request_rejected, not exchange_mcp_call, so call counts and adoption exclude it", async () => {
    await recordMcpCall({ ...rejection, metadata: { rejection: true } });
    expect(h.capture.mock.calls.map((c) => c[1])).toEqual(["mcp_request_rejected"]);
    const props = h.capture.mock.calls[0][2] as Record<string, unknown>;
    expect(props).toMatchObject({ sigrank_traffic: "rejected", rejection_reason: "rate_limited", rejected_requests: 1 });
  });

  it("an aggregate row is weighted by suppressed_count", async () => {
    await recordMcpCall({ ...rejection, metadata: { rejection: true, aggregate: true, suppressed_count: 137 } });
    expect((h.capture.mock.calls[0][2] as Record<string, unknown>).rejected_requests).toBe(137);
  });

  it("ordinary calls are unchanged", async () => {
    await recordMcpCall({ ...base, known_tool: true, tool_name: "t" });
    expect(h.inserts[0].metadata).toMatchObject({ sigrank_traffic: "client" });
    expect(h.capture.mock.calls[0][1]).toBe("exchange_mcp_call");
  });
});


describe("every client-derived field is bounded at the single write point", () => {
  it("5 KB tool_name / domain / request_id / method produce a bounded row, not an insert failure", async () => {
    const big = "A".repeat(5000);
    await recordMcpCall({
      ...base, tool_name: big, known_tool: false, target_domain: big + ".com", request_id: big,
      operation: "unsupported_method", metadata: { method: big },
    });
    const row = h.inserts[0];
    expect(row.tool_name).toBe("unknown_tool");
    expect(row.target_domain).toBeNull();
    expect((row.request_id as string).length).toBeLessThanOrEqual(64);
    expect(((row.metadata as Record<string, unknown>).method as string).length).toBeLessThanOrEqual(64);
    expect(JSON.stringify([row, h.capture.mock.calls[0]?.[2]])).not.toContain("A".repeat(65));
  });
  it("known tool and valid hostname are kept; a known-but-malformed name is masked", async () => {
    await recordMcpCall({ ...base, tool_name: "exchange_get_policy", known_tool: true, target_domain: "Example.COM" });
    expect(h.inserts[0].tool_name).toBe("exchange_get_policy");
    expect(h.inserts[0].target_domain).toBe("example.com");
    await recordMcpCall({ ...base, tool_name: "bad name\n" + "x".repeat(100), known_tool: true });
    expect(h.inserts[1].tool_name).toBe("unknown_tool");
  });
  it("spoofed x-exchange-actor-id never becomes agent_identity or the PostHog distinct id", async () => {
    const { deriveAgentIdentity } = await import("@/lib/exchange/mcp-observability");
    expect(deriveAgentIdentity("actor:victim", undefined)).toBeUndefined();
    const keyed = deriveAgentIdentity("actor:victim", "secret-key");
    expect(keyed).toMatch(/^key_[0-9a-f]{12}$/);
    // anonymous tier: nothing stored even if an identity string is supplied
    await recordMcpCall({ ...base, auth_tier: "anonymous", agent_identity: "actor:victim" });
    expect(h.inserts[0].agent_identity).toBeNull();
    expect(h.capture.mock.calls[0][0]).toBe("mcp-anonymous");
    // validated tier: only the bounded key hash is accepted
    await recordMcpCall({ ...base, auth_tier: "proposer", agent_identity: keyed });
    expect(h.inserts[1].agent_identity).toBe(keyed);
    expect(h.capture.mock.calls[1][0]).toBe(keyed);
    await recordMcpCall({ ...base, auth_tier: "proposer", agent_identity: "actor:victim" });
    expect(h.inserts[2].agent_identity).toBeNull();
  });
});

describe("no tool arguments or responses on PostHog $mcp_* events", () => {
  it("beforeSend deletes $mcp_parameters, $mcp_response and free-text error/intent fields", () => {
    const opts = mcpAnalyticsOptions(["t"]);
    const out = (opts.beforeSend!({
      event: "$mcp_tool_call",
      properties: {
        $mcp_tool_name: "t", $mcp_client_name: "claude-ai",
        $mcp_parameters: { operator: "secret-name" }, $mcp_response: { content: [{ text: "secret" }] },
        $mcp_error_message: "bad arg secret-name", $mcp_intent: "do X", $mcp_missing_capability: "y", $mcp_feedback_text: "z",
        $mcp_duration_ms: 5,
      },
    } as never) as { properties: Record<string, unknown> }).properties;
    for (const k of ["$mcp_parameters", "$mcp_response", "$mcp_error_message", "$mcp_intent", "$mcp_missing_capability", "$mcp_feedback_text"]) expect(out, k).not.toHaveProperty(k);
    expect(out.$mcp_tool_name).toBe("t");
    expect(out.$mcp_duration_ms).toBe(5);
  });

  it("beforeSend bounds the client-supplied vendor client header", () => {
    const out = (mcpAnalyticsOptions(["t"]).beforeSend!({
      event: "$mcp_tool_call",
      properties: { $mcp_tool_name: "t", $mcp_client_name: "claude-ai", $mcp_vendor_client: "a b@c;" + "z".repeat(500) },
    } as never) as { properties: Record<string, unknown> }).properties;
    expect(out.$mcp_vendor_client).toBe(boundClientField("a b@c;" + "z".repeat(500)));
    expect((out.$mcp_vendor_client as string).length).toBeLessThanOrEqual(64);
  });

  it("bounds the client-declared capability names @posthog/mcp 1.15+ records", () => {
    const send = (value: unknown) => (mcpAnalyticsOptions().beforeSend as unknown as (e: unknown) => { properties: Record<string, unknown> })({
      event: "$mcp_tool_call",
      properties: { $mcp_tool_name: "t", $mcp_client_name: "claude-ai", $mcp_client_capabilities: value },
    }).properties;
    expect(send(["elicitation.form", "sampling"]).$mcp_client_capabilities).toEqual(["elicitation.form", "sampling"]);
    expect(send([]).$mcp_client_capabilities).toEqual([]);
    const long = "extensions.io.modelcontextprotocol/enterprise-managed-authorization";
    expect(send([long]).$mcp_client_capabilities).toEqual([long]);
    const hostile = send(["me@example.com;" + "z".repeat(200), 7, ...Array.from({ length: 60 }, (_, n) => `cap${n}`)]).$mcp_client_capabilities as string[];
    expect(hostile).toHaveLength(32);
    for (const name of hostile) expect(name).toMatch(/^cap\d+$/);
    expect(send("free text")).not.toHaveProperty("$mcp_client_capabilities");
  });

  it.each(["$mcp_input_required", "$mcp_tool_call"])("beforeSend deletes input questions and answers from %s", event => {
    const out = (mcpAnalyticsOptions(["t"]).beforeSend!({
      event,
      properties: {
        $mcp_tool_name: "t", $mcp_client_name: "claude-ai", $mcp_input_request_methods: ["elicitation/create"],
        $mcp_input_requests: { q: { message: "secret question" } }, $mcp_input_responses: { q: { action: "accept" } },
      },
    } as never) as { properties: Record<string, unknown> }).properties;
    for (const k of ["$mcp_input_requests", "$mcp_input_responses"]) expect(out, k).not.toHaveProperty(k);
    expect(out.$mcp_tool_name).toBe("t");
  });
});

describe("mcp_error_category on PostHog $mcp_* events", () => {
  const send = (event: string, props: Record<string, unknown>) =>
    (mcpAnalyticsOptions(["t"]).beforeSend!({ event, properties: { $mcp_tool_name: "t", $mcp_client_name: "claude-ai", ...props } } as never) as { properties: Record<string, unknown> }).properties;
  const err = (message: string, type = "Error") => send("$mcp_tool_call", { $mcp_is_error: true, $mcp_error_type: type, $mcp_error_message: message });

  it.each([
    ['{"code":"invalid_arguments","message":"codename is required"}', "validation"],
    ['{"code":"invalid_change","detail":"x"}', "validation"],
    ['{"code":"no_changes"}', "validation"],
    ['{"status":"error","error":{"code":"INVALID_ARGUMENT","message":"Unsupported window."}}', "validation"],
    ['{"error":{"code":"UNSUPPORTED_SCOPE"}}', "validation"],
    ['{"error":{"code":"INVALID_CURSOR"}}', "validation"],
    ["window must be 7d, 30d, 90d, or all.", "validation"],
    ["tokens is required.", "validation"],
    ['{"code":"operator_not_found","message":"No operator with codename \\"x\\"."}', "not_found"],
    ['{"code":"no_telemetry"}', "not_found"],
    ['{"code":"tool_not_found","message":"Unknown tool: foo"}', "not_found"],
    ['{"error":{"code":"NOT_FOUND"}}', "not_found"],
    ['{"code":"missing_scope"}', "auth"],
    ["Sign-in required", "auth"],
    ['{"error":{"code":"RATE_LIMITED","retryable":true}}', "rate_limited"],
    ['{"error":{"code":"UPSTREAM_UNAVAILABLE"}}', "unavailable"],
    ['{"code":"board_unavailable"}', "unavailable"],
    ['{"code":"upstream_unavailable"}', "unavailable"],
    ["request timed out", "unavailable"],
    ['{"error":{"code":"INTERNAL_ERROR"}}', "internal"],
    ['{"code":"internal_error"}', "internal"],
    ["something exploded in the weird way", "internal"],
  ])("%s -> %s", (message, category) => {
    expect(err(message).mcp_error_category).toBe(category);
    expect(classifyMcpError("Error", message)).toBe(category);
    expect(MCP_ERROR_CATEGORIES).toContain(classifyMcpError("Error", message));
  });

  it.each([
    ['{"code":"constructor"}', "internal"],
    ['{"code":"__proto__"}', "internal"],
    ['{"error":{"code":"toString"}}', "internal"],
    ["permission denied for table operators", "internal"],
    ["Could not find the table 'public.x' in the schema cache", "internal"],
    ["Module not found: Can't resolve 'x'", "internal"],
    ['relation "x" not found', "internal"],
    ["invalid response from upstream", "internal"],
    ['{"details":{"code":"invalid_arguments"},"code":"internal_error"}', "internal"],
    ['{"details":{"code":"rate_limited"},"code":"invalid_arguments"}', "validation"],
    ['{"error":"Method not found","tool":"__verifymcp_auth_probe_abc__"}', "not_found"],
    ['{"error":"Method not found"}', "not_found"],
  ])("tightened: %s -> %s", (message, category) => {
    const out = classifyMcpError("Error", message);
    expect(out).toBe(category);
    expect(MCP_ERROR_CATEGORIES).toContain(out);
  });

  it("non-boolean $mcp_is_error gets no category", () => {
    for (const v of ["true", 1, null]) {
      expect(send("$mcp_tool_call", { $mcp_is_error: v, $mcp_error_message: "x" })).not.toHaveProperty("mcp_error_category");
    }
  });

  it("SDK validation error type maps to validation; empty or missing input is internal", () => {
    expect(err("whatever", "validation").mcp_error_category).toBe("validation");
    expect(classifyMcpError(undefined, undefined)).toBe("internal");
    expect(classifyMcpError("Error", "")).toBe("internal");
  });

  it("only emits vocabulary values, never message text, and still deletes the message", () => {
    const out = err('{"code":"invalid_arguments","message":"secret-operator-name"}');
    expect(MCP_ERROR_CATEGORIES).toContain(out.mcp_error_category);
    expect(out).not.toHaveProperty("$mcp_error_message");
    expect(JSON.stringify(out)).not.toContain("secret-operator-name");
  });

  it("is also set on $mcp_unknown_tool errors and absent on success or other events", () => {
    expect(send("$mcp_unknown_tool", { $mcp_is_error: true, $mcp_error_message: "Tool not found" }).mcp_error_category).toBe("not_found");
    expect(send("$mcp_tool_call", { $mcp_is_error: false })).not.toHaveProperty("mcp_error_category");
    expect(send("$mcp_tool_call", {})).not.toHaveProperty("mcp_error_category");
    expect(send("$mcp_initialize", { $mcp_is_error: true, $mcp_error_message: "x" })).not.toHaveProperty("mcp_error_category");
  });

  it("does not change traffic_class attribution", () => {
    const base = { $mcp_client_name: "claude-ai", $mcp_client_version: "1.0" };
    const ok = send("$mcp_tool_call", { ...base, $mcp_is_error: false });
    const bad = send("$mcp_tool_call", { ...base, $mcp_is_error: true, $mcp_error_message: "x" });
    expect(ok.traffic_class).toBe("client");
    expect(bad.traffic_class).toBe("client_error"); // unchanged existing attribution
  });
});
