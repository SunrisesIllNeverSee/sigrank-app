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

const base = { server_id: "sigrank", transport: "remote_mcp", operation: "tools_call", result: "success" } as const;

beforeEach(() => {
  h.capture.mockClear();
  h.inserts.length = 0;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
});

describe("M5: client-controlled strings are bounded before storage/export", () => {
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

describe("M6: rejection rows are not calls", () => {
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
