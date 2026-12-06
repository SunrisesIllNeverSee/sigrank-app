// @vitest-environment node
/**
 * Exchange MCP route behaviour on the SDK handler: error sanitising, initialize
 * recording, SDK rejections, batches, argument coercion and response shaping.
 *
 * recordMcpCall is mocked so the telemetry rows can be asserted; everything
 * else is real: resolveScopes / validateAgentKey (no Supabase env, so a bad key
 * exercises the failure path), deriveAuthTier, the SDK handler and the route.
 * Only the tool dispatcher is wrapped so one test can make it throw.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  record: vi.fn(async (_r: Record<string, unknown>) => {}),
  dispatchThrows: false,
}));

vi.mock("@/lib/exchange/mcp-observability", async (orig) => ({
  ...(await orig<typeof import("@/lib/exchange/mcp-observability")>()),
  recordMcpCall: h.record,
}));
vi.mock("@/lib/exchange/mcp-server", async (orig) => {
  const real = await orig<typeof import("@/lib/exchange/mcp-server")>();
  return {
    ...real,
    dispatchExchangeTool: (...args: Parameters<typeof real.dispatchExchangeTool>) => {
      if (h.dispatchThrows) throw new Error('relation "exchange_secret_table" does not exist (postgres://user:pw@internal-host)');
      return real.dispatchExchangeTool(...args);
    },
  };
});

process.env.EXCHANGE_REFERENCE_ADMIN_KEY = "test-admin-key-for-route-behaviour";
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

import { POST } from "@/app/api/exchange/mcp/route";
import { GET as agentsGuide } from "@/app/agents.md/route";
import { resetRejectionBudget, DETAIL_PER_KEY } from "@/lib/mcp/rejection-telemetry";

const URL_ = "https://signalaf.com/api/exchange/mcp";
const KEY = "test-admin-key-for-route-behaviour";
const BOTH = "application/json, text/event-stream";

function req(body: unknown, headers: Record<string, string | undefined> = {}) {
  const merged: Record<string, string | undefined> = { "content-type": "application/json", accept: BOTH, ...headers };
  return new NextRequest(URL_, {
    method: "POST",
    headers: Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as Record<string, string>,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
async function bodyOf(res: Response): Promise<any> {
  const text = (await res.text()).trim();
  if (!text) return null;
  const frames = [...text.matchAll(/^data:\s*(.*)$/gm)].map((m) => m[1]).filter(Boolean);
  return JSON.parse(frames.length ? frames[0] : text);
}
const rows = () => h.record.mock.calls.map((c) => c[0]);
const modernMeta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
const modern = (method: string, params: Record<string, unknown> = {}, headers: Record<string, string | undefined> = {}) =>
  req(
    { jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: modernMeta } },
    { "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}), ...headers },
  );
const legacy = (body: unknown, headers: Record<string, string | undefined> = {}) =>
  req(body, { "mcp-protocol-version": "2025-06-18", ...headers });
const init = (v = "2025-06-18") => ({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: v, capabilities: {}, clientInfo: { name: "t", version: "1" } } });

beforeEach(() => { h.record.mockClear(); h.dispatchThrows = false; });

describe("unexpected failures never leak internal text and are recorded", () => {
  const BAD = { "x-exchange-agent-key": "definitely-not-a-key" };
  const noLeak = async (res: Response) => {
    const text = await res.text();
    expect(text).not.toMatch(/supabase|credentials|postgres|relation|internal-host|secret_table/i);
    return JSON.parse(text);
  };

  it("legacy tools/list with a bad key and no Supabase env: HTTP 500, fixed -32603, one internal_error row", async () => {
    const res = await POST(legacy({ jsonrpc: "2.0", id: 7, method: "tools/list" }, BAD));
    expect(res.status).toBe(500);
    expect(await noLeak(res)).toEqual({ jsonrpc: "2.0", id: 7, error: { code: -32603, message: "Internal error" } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ operation: "tools_list", result: "error", error_code: "internal_error", server_id: "contribution-exchange" });
  });

  it("modern tools/call with a bad key: same fixed 500 and a tools_call internal_error row", async () => {
    const res = await POST(modern("tools/call", { name: "exchange_get_signal", arguments: {} }, BAD));
    expect(res.status).toBe(500);
    expect((await noLeak(res)).error).toEqual({ code: -32603, message: "Internal error" });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ operation: "tools_call", tool_name: "exchange_get_signal", known_tool: true, result: "error", error_code: "internal_error", protocol_version: "2026-07-28" });
  });

  it("a throwing dispatcher (valid key) is sanitised the same way and keeps scopes/tier in the row", async () => {
    h.dispatchThrows = true;
    const res = await POST(legacy({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "exchange_propose", arguments: {} } }, { "x-exchange-agent-key": KEY }));
    expect(res.status).toBe(500);
    expect((await noLeak(res)).error).toEqual({ code: -32603, message: "Internal error" });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ operation: "tools_call", tool_name: "exchange_propose", result: "error", error_code: "internal_error", auth_tier: expect.not.stringMatching(/^anonymous$/) });
    expect(rows()[0].scopes).toContain("exchange:propose");
  });
});

describe("initialize is recorded only after the SDK decides", () => {
  it("a successful initialize is recorded as success", async () => {
    const res = await POST(req(init("2025-11-25")));
    expect(res.status).toBe(200);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ operation: "initialize", result: "success", protocol_version: "2025-11-25" });
    expect(rows()[0].error_code).toBeUndefined();
  });

  it("an unknown requested version is a legitimate negotiated 200 and is recorded success", async () => {
    const res = await POST(req(init("1999-01-01")));
    expect(res.status).toBe(200);
    expect(rows()[0]).toMatchObject({ operation: "initialize", result: "success" });
  });

  it("initialize with Content-Type text/plain (SDK 415) is NOT a success", async () => {
    const res = await POST(req(init(), { "content-type": "text/plain" }));
    expect(res.status).toBe(415);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ operation: "initialize", result: "invalid_request", error_code: "unsupported_media_type" });
  });

  it("initialize carrying a modern MCP-Protocol-Version header (SDK -32020) is NOT a success", async () => {
    const res = await POST(req(init(), { "mcp-protocol-version": "2026-07-28" }));
    expect(res.status).toBe(400);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ operation: "initialize", result: "invalid_request", error_code: "header_mismatch" });
  });

  it("an oversize body is refused (413) before parsing and recorded as payload_too_large", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { pad: "x".repeat(4 * 1024 * 1024 + 10) } });
    const res = await POST(req(big));
    expect(res.status).toBe(413);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ operation: "invalid_request", result: "invalid_request", error_code: "payload_too_large" });
  });
});

describe("SDK-originated rejections are recorded with bounded codes", () => {
  const expectOne = (error_code: string, operation = "invalid_request") => {
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ operation, result: "invalid_request", error_code });
  };

  it("Mcp-Method header that disagrees with the body: -32020 -> header_mismatch", async () => {
    const res = await POST(modern("tools/list", {}, { "mcp-method": "tools/call" }));
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).error.code).toBe(-32020);
    expectOne("header_mismatch");
  });

  it("Mcp-Name header naming a different tool than the body: header_mismatch", async () => {
    const res = await POST(modern("tools/call", { name: "exchange_get_signal", arguments: {} }, { "mcp-name": "exchange_propose" }));
    expect(res.status).toBe(400);
    expectOne("header_mismatch");
  });

  it("modern header without the _meta envelope: -32602 -> invalid_params", async () => {
    const res = await POST(req({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": "2026-07-28" }));
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).error.code).toBe(-32602);
    expectOne("invalid_params");
  });

  it("envelope without the MCP-Protocol-Version header: -32020 -> header_mismatch", async () => {
    const res = await POST(req({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: modernMeta } }));
    expect(res.status).toBe(400);
    expectOne("header_mismatch");
  });

  it("envelope version that differs from the header (unsupported _meta version) is -32020, not -32022", async () => {
    const res = await POST(req(
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { ...modernMeta, "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } },
      { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" },
    ));
    expect((await bodyOf(res)).error.code).toBe(-32020);
    expectOne("header_mismatch");
  });

  it("envelope and header agreeing on an unknown version: -32022 -> unsupported_protocol", async () => {
    const res = await POST(req(
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { ...modernMeta, "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } },
      { "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" },
    ));
    expect(res.status).toBe(400);
    expectOne("unsupported_protocol");
  });

  it("wrong Content-Type on tools/list (415) -> unsupported_media_type, both eras", async () => {
    for (const r of [legacy({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "content-type": "text/plain" }), modern("tools/list", {}, { "content-type": "text/plain" })]) {
      h.record.mockClear();
      expect((await POST(r)).status).toBe(415);
      expectOne("unsupported_media_type");
    }
  });

  it("unknown method stays unsupported_method/method_not_found, recorded once (legacy and modern)", async () => {
    for (const r of [legacy({ jsonrpc: "2.0", id: 1, method: "resources/list" }), modern("resources/list")]) {
      h.record.mockClear();
      const body = await bodyOf(await POST(r));
      expect(body.error.code).toBe(-32601);
      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toMatchObject({ operation: "unsupported_method", result: "error", error_code: "method_not_found", metadata: { method: "resources/list" } });
    }
  });

  it("error_code values are a closed set (no caller text reaches telemetry)", async () => {
    const odd = "x".repeat(40) + "<script>";
    await POST(legacy({ jsonrpc: "2.0", id: 1, method: odd }));
    await POST(modern("tools/list", {}, { "mcp-method": odd }));
    const allowed = new Set(["method_not_found", "header_mismatch", "invalid_params", "unsupported_protocol", "unsupported_media_type", "not_acceptable", "payload_too_large", "method_not_allowed", "invalid_request", "parse_error", "internal_error", "sdk_rejected", "missing_tool_name"]);
    for (const r of rows()) expect(allowed.has(String(r.error_code)), String(r.error_code)).toBe(true);
  });
});

describe("batches are decided by the SDK per era", () => {
  const batch = [
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { jsonrpc: "2.0", id: 2, method: "ping" },
  ];

  it("2025-03-26 (batches required): answered with one response per request; tools/list recorded once", async () => {
    const res = await POST(legacy(batch, { "mcp-protocol-version": "2025-03-26" }));
    expect(res.status).toBe(200);
    const text = await res.text();
    const msgs = [...text.matchAll(/^data:\s*(.*)$/gm)].map((m) => JSON.parse(m[1])).flatMap((m) => (Array.isArray(m) ? m : [m]));
    expect(msgs.map((m) => m.id).sort()).toEqual([1, 2]);
    expect(rows().filter((r) => r.operation === "tools_list")).toHaveLength(1);
  });

  it("a batch cannot escalate scope: an anonymous mutation call inside a batch is denied", async () => {
    const res = await POST(legacy(
      [{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "exchange_propose", arguments: {} } }, { jsonrpc: "2.0", id: 2, method: "tools/list" }],
      { "mcp-protocol-version": "2025-03-26" },
    ));
    const text = await res.text();
    const msgs = [...text.matchAll(/^data:\s*(.*)$/gm)].map((m) => JSON.parse(m[1])).flatMap((m) => (Array.isArray(m) ? m : [m]));
    const call = msgs.find((m) => m.id === 1);
    expect(call.result).toMatchObject({ required_scope: "exchange:propose", authoritative_exchange_state_advanced: false });
    expect(rows().some((r) => r.result === "denied" && r.error_code === "missing_scope")).toBe(true);
  });

  it("a batch under the modern header/envelope is rejected by the SDK and recorded", async () => {
    const res = await POST(req(
      [{ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: modernMeta } }],
      { "mcp-protocol-version": "2026-07-28" },
    ));
    expect(res.status).toBe(400);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ operation: "invalid_request", result: "invalid_request" });
  });

  it("an empty batch is rejected by the SDK (-32600) and recorded", async () => {
    const res = await POST(legacy([]));
    expect(res.status).toBe(400);
    expect(rows()[0]).toMatchObject({ operation: "invalid_request", error_code: "invalid_request" });
  });

  it("telemetry is bounded per message: a 10-element batch (the cap) of tools/list writes at most one row per element", async () => {
    const big = Array.from({ length: 10 }, (_, i) => ({ jsonrpc: "2.0", id: i + 1, method: "tools/list" }));
    const res = await POST(legacy(big, { "mcp-protocol-version": "2025-03-26" }));
    expect(res.status).toBe(200);
    await res.text();
    expect(rows().length).toBeLessThanOrEqual(10);
  });
});

describe("batch error telemetry: one row per distinct failing request", () => {
  const msgsOf = (text: string) => [...text.matchAll(/^data:\s*(.*)$/gm)].map((m) => JSON.parse(m[1])).flatMap((m) => (Array.isArray(m) ? m : [m]));

  it("two handler internal errors in one batch: each recorded once by its handler, none duplicated by the route", async () => {
    const res = await POST(legacy(
      [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { jsonrpc: "2.0", id: 2, method: "tools/list" }],
      { "mcp-protocol-version": "2025-03-26", "x-exchange-agent-key": "definitely-not-a-key" },
    ));
    await res.text();
    const internal = rows().filter((r) => r.error_code === "internal_error");
    expect(internal).toHaveLength(2);
    expect(internal.every((r) => r.operation === "tools_list")).toBe(true);
  });

  it("the same error code on two different requests is recorded for each request", async () => {
    const res = await POST(legacy(
      [{ jsonrpc: "2.0", id: 1, method: "no/such" }, { jsonrpc: "2.0", id: 2, method: "also/missing" }],
      { "mcp-protocol-version": "2025-03-26" },
    ));
    const ids = msgsOf(await res.text()).filter((m) => m.error?.code === -32601).map((m) => m.id).sort();
    expect(ids).toEqual([1, 2]);
    expect(rows().filter((r) => r.error_code === "method_not_found")).toHaveLength(2);
  });
});

describe("argument coercion with a client content-length", () => {
  it("a coerced body is forwarded without the stale content-length and still succeeds", async () => {
    const raw = JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "exchange_get_signal", arguments: "oops" } });
    const res = await POST(legacy(raw, { "content-length": String(Buffer.byteLength(raw)) }));
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(JSON.parse(body.result.content[0].text)).toMatchObject({ code: "invalid_arguments" });
  });
});

describe("non-object tools/call arguments keep the pre-migration tool-level result", () => {
  for (const [label, args] of [["string", "oops"], ["array", [1]], ["null", null], ["number", 5]] as const) {
    it(`arguments=${label}: invalid_arguments tool result (not an SDK -32602), recorded as a tools_call error`, async () => {
      h.record.mockClear();
      const res = await POST(legacy({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "exchange_get_signal", arguments: args } }));
      expect(res.status).toBe(200);
      const body = await bodyOf(res);
      expect(body.error).toBeUndefined();
      expect(body.result.isError).toBe(true);
      expect(JSON.parse(body.result.content[0].text)).toMatchObject({ code: "invalid_arguments" });
      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toMatchObject({ operation: "tools_call", tool_name: "exchange_get_signal", error_code: "invalid_arguments" });
    });
  }
});

describe("Accept leniency and response shaping", () => {
  const list = { jsonrpc: "2.0", id: 2, method: "tools/list" };

  for (const [label, accept] of [["no Accept", undefined], ["application/json only", "application/json"], ["text/event-stream only", "text/event-stream"]] as const) {
    it(`legacy, ${label}: served (no 406)`, async () => {
      const res = await POST(legacy(list, { accept }));
      expect(res.status).toBe(200);
      const body = await bodyOf(res);
      expect(body.result.tools.length).toBeGreaterThan(0);
    });
    it(`modern, ${label}: served (no 406)`, async () => {
      const res = await POST(modern("tools/list", {}, { accept }));
      expect(res.status).toBe(200);
      expect((await bodyOf(res)).result.tools.length).toBeGreaterThan(0);
    });
  }

  it("a client that did not ask for SSE gets plain JSON with no SSE-only headers", async () => {
    for (const accept of [undefined, "application/json"]) {
      const res = await POST(legacy(list, { accept }));
      expect(res.headers.get("content-type")).toMatch(/^application\/json/);
      expect(res.headers.get("connection")).toBeNull();
      expect(res.headers.get("x-accel-buffering")).toBeNull();
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("content-length")).toBeNull();
      expect(JSON.parse(await res.text()).id).toBe(2);
    }
  });

  it("an SSE-capable client keeps the SDK's SSE framing", async () => {
    const res = await POST(legacy(list, { accept: "text/event-stream" }));
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
  });

  it("initialize restores the negotiated MCP-Protocol-Version response header (SSE and JSON clients)", async () => {
    for (const accept of [BOTH, "application/json"]) {
      const res = await POST(req(init("2025-03-26"), { accept }));
      expect(res.status).toBe(200);
      expect(res.headers.get("mcp-protocol-version")).toBe("2025-03-26");
    }
    const unknown = await POST(req(init("1999-01-01")));
    expect(unknown.headers.get("mcp-protocol-version")).toBe((await bodyOf(unknown)).result.protocolVersion);
  });
});

describe("recordMcpCall operation and tier per path (real deriveAuthTier / resolveScopes)", () => {
  it("each path records exactly one row with the right operation, result and tier", async () => {
    const cases: Array<[string, NextRequest, Record<string, unknown>]> = [
      ["initialize", req(init()), { operation: "initialize", result: "success" }],
      ["tools/list anonymous", legacy({ jsonrpc: "2.0", id: 1, method: "tools/list" }), { operation: "tools_list", result: "success", auth_tier: "anonymous" }],
      ["tools/list keyed", legacy({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "x-exchange-agent-key": KEY }), { operation: "tools_list", result: "success" }],
      ["tools/call denied", legacy({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "exchange_propose", arguments: {} } }), { operation: "tools_call", result: "denied", error_code: "missing_scope", auth_tier: "anonymous" }],
      ["tools/call keyed handler error", legacy({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "exchange_propose", arguments: {} } }, { "x-exchange-agent-key": KEY }), { operation: "tools_call", tool_name: "exchange_propose", known_tool: true }],
      ["unknown tool", legacy({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nope", arguments: {} } }), { operation: "tools_call", tool_name: "nope", known_tool: false }],
      ["missing tool name", legacy({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {} }), { operation: "tools_call", result: "invalid_request", error_code: "missing_tool_name" }],
      ["unknown method", legacy({ jsonrpc: "2.0", id: 1, method: "prompts/list" }), { operation: "unsupported_method", error_code: "method_not_found" }],
      ["malformed json", legacy("{nope"), { operation: "invalid_request", error_code: "parse_error" }],
      ["invalid envelope", legacy({ foo: 1 }), { operation: "invalid_request", error_code: "invalid_request" }],
    ];
    const rejectionLabels = ["missing tool name", "unknown method", "malformed json", "invalid envelope"];
    for (const [label, r, expected] of cases) {
      h.record.mockClear();
      resetRejectionBudget();
      await POST(r);
      expect(rows(), label).toHaveLength(1);
      expect(rows()[0], label).toMatchObject({ server_id: "contribution-exchange", transport: "remote_mcp", ...expected });
      // The route's own rejections are rejection traffic (excluded from calls by 0063).
      if (rejectionLabels.includes(label)) expect(rows()[0].metadata, label).toMatchObject({ rejection: true });
      else expect((rows()[0].metadata as { rejection?: boolean } | undefined)?.rejection, label).toBeUndefined();
    }
    // The keyed list carries the elevated tier and the granted scopes.
    h.record.mockClear();
    await POST(legacy({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "x-exchange-agent-key": KEY }));
    expect(rows()[0].auth_tier).not.toBe("anonymous");
    expect(rows()[0].scopes).toEqual(expect.arrayContaining(["exchange:read", "exchange:propose", "exchange:attempt"]));
  });
});

describe("route rejections go through the bounded rejection budget", () => {
  it("a flood of malformed POSTs writes at most DETAIL_PER_KEY detail rows (rest aggregated), all marked rejection", async () => {
    resetRejectionBudget();
    h.record.mockClear();
    for (let i = 0; i < 40; i++) await POST(legacy("{nope"));
    const flood = rows();
    expect(flood.length).toBe(DETAIL_PER_KEY);
    for (const r of flood) expect(r).toMatchObject({ operation: "invalid_request", error_code: "parse_error", metadata: { rejection: true } });
  });
  it("payload_too_large keeps its error_code and is a rejection row", async () => {
    resetRejectionBudget();
    h.record.mockClear();
    const res = await POST(legacy("x".repeat(5 * 1024 * 1024)));
    expect(res.status).toBe(413);
    expect(rows()[0]).toMatchObject({ error_code: "payload_too_large", metadata: { rejection: true } });
  });
});

describe("the missing_scope denial keeps the pre-migration (main c968988c) result shape", () => {
  const call = { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "exchange_propose", arguments: {} } };
  const MAIN_SHAPE = {
    error: "Missing required scope: exchange:propose",
    required_scope: "exchange:propose",
    available_scopes: ["exchange:read"],
    authoritative_exchange_state_advanced: false,
  };

  it("legacy era: main's fields unchanged; the SDK's only addition is an empty content array (valid CallToolResult)", async () => {
    // Not byte-identical to main: the SDK normalises a tool result lacking `content` to `content: []`. Additive and
    // spec-valid; the denial remains a result object (no isError, no JSON-RPC error), exactly as on main.
    expect((await bodyOf(await POST(legacy(call)))).result).toEqual({ ...MAIN_SHAPE, content: [] });
  });

  it("modern era: same fields; the only additions are the SDK's own result envelope", async () => {
    const { result } = await bodyOf(await POST(modern("tools/call", { name: "exchange_propose", arguments: {} })));
    expect(result).toMatchObject(MAIN_SHAPE);
    const sdkEnvelope = new Set(["resultType", "ttlMs", "cacheScope", "_meta", "content"]);
    for (const k of Object.keys(result)) expect(k in MAIN_SHAPE || sdkEnvelope.has(k), `unexpected field ${k}`).toBe(true);
  });
});

describe("the agents.md 2026-07-28 example matches what the server enforces", () => {
  async function documented() {
    const md = await (await agentsGuide()).text();
    const block = md.split("A minimal tools/call request:")[1].split("```")[1].trim();
    const [head, body] = block.split(/\n\s*\n/);
    const headers: Record<string, string> = {};
    for (const line of head.split("\n").slice(1)) {
      const i = line.indexOf(":");
      headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    return { headers, body };
  }

  it("the documented request is accepted", async () => {
    const { headers, body } = await documented();
    const res = await POST(new NextRequest(URL_, { method: "POST", headers, body }));
    const out = await bodyOf(res);
    expect(res.status).toBe(200);
    expect(out.error).toBeUndefined();
    expect(out.result).toBeDefined();
  });

  it("dropping the documented Mcp-Name header is rejected", async () => {
    const { headers, body } = await documented();
    delete headers["mcp-name"];
    const res = await POST(new NextRequest(URL_, { method: "POST", headers, body }));
    const out = await bodyOf(res);
    expect(res.status >= 400 || out?.error).toBeTruthy();
  });
});
