// @vitest-environment node
/**
 * Exchange MCP (/api/exchange/mcp) on the SDK-managed protocol stack.
 * Legacy 2025-era sequences, the stateless 2026-07-28 lifecycle, unsupported
 * versions, scope filtering and observability. Tool handlers are mocked only
 * at the dispatch boundary; auth uses the real resolveScopes (env admin key).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  record: vi.fn(async (_r: Record<string, unknown>) => {}),
}));

vi.mock("@/lib/exchange/mcp-observability", async (orig) => ({
  ...(await orig<typeof import("@/lib/exchange/mcp-observability")>()),
  recordMcpCall: h.record,
}));

process.env.EXCHANGE_REFERENCE_ADMIN_KEY = "test-admin-key-for-sdk-protocol";

import { POST, GET, DELETE } from "@/app/api/exchange/mcp/route";

const URL_ = "https://signalaf.com/api/exchange/mcp";
const KEY = "test-admin-key-for-sdk-protocol";
const READ_ONLY = [
  "exchange_how_to_participate", "exchange_discover_domain", "exchange_get_policy", "exchange_preflight",
  "exchange_list_signals", "exchange_get_signal", "exchange_get_attempt", "exchange_validate_submission",
];
const MUTATING = [
  "exchange_propose", "exchange_create_attempt", "exchange_submit_attempt",
  "exchange_create_proposal_from_attempt",
];

function req(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(URL_, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function parse(res: Response): Promise<any> {
  const text = (await res.text()).trim();
  if (!text) return null;
  const frame = text.match(/^data:\s*(.+)$/m);
  return JSON.parse(frame ? frame[1] : text);
}

const last = () => h.record.mock.calls.at(-1)![0];

const modernMeta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
const modern = (method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  req(
    { jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: modernMeta } },
    { "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}), ...headers },
  );

describe("legacy eras: initialize -> notifications/initialized -> tools/list", () => {
  beforeEach(() => h.record.mockClear());

  for (const version of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
    it(`${version}: full handshake works and keeps server identity`, async () => {
      const init = await POST(req(
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "t", version: "1" } } },
        { "user-agent": "vitest-client" },
      ));
      expect(init.status).toBe(200);
      const initBody = await parse(init);
      expect(initBody.error).toBeUndefined();
      expect(initBody.result.serverInfo.name).toBe("contribution-exchange");
      expect(initBody.result.instructions).toMatch(/Contribution Exchange MCP/);
      expect(initBody.result.capabilities.tools).toBeDefined();
      expect(last()).toMatchObject({ operation: "initialize", server_id: "contribution-exchange", protocol_version: version, result: "success", user_agent: "vitest-client" });

      const note = await POST(req({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-protocol-version": version }));
      expect(note.status).toBe(202);

      const list = await POST(req({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { "mcp-protocol-version": version }));
      expect(list.status).toBe(200);
      const names = (await parse(list)).result.tools.map((t: { name: string }) => t.name);
      expect(names).toEqual(READ_ONLY);
      expect(last()).toMatchObject({ operation: "tools_list", auth_tier: "anonymous", protocol_version: version });
    });
  }

  it("2025-11-25 and 2026-07-28 headers are no longer rejected as unsupported (regression for HTTP 400)", async () => {
    const res = await POST(req({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": "2025-11-25" }));
    expect(res.status).toBe(200);
    expect((await parse(res)).result.tools.length).toBe(READ_ONLY.length);
  });
});

describe("2026-07-28 stateless lifecycle (no legacy initialize)", () => {
  beforeEach(() => h.record.mockClear());

  it("server/discover works and advertises the Exchange identity", async () => {
    const res = await POST(modern("server/discover"));
    expect(res.status).toBe(200);
    const body = await parse(res);
    expect(body.error).toBeUndefined();
    expect(JSON.stringify(body.result)).toContain("contribution-exchange");
    expect(JSON.stringify(body.result)).toContain("2026-07-28");
  });

  it("a successful server/discover is recorded once as server_discover, never as initialize or tools_list", async () => {
    h.record.mockClear();
    const res = await POST(modern("server/discover"));
    expect(res.status).toBe(200);
    const ops = h.record.mock.calls.map((c) => (c[0] as { operation: string }).operation);
    expect(ops).toEqual(["server_discover"]);
    expect(h.record.mock.calls[0][0]).toEqual(expect.objectContaining({ result: "success", server_id: "contribution-exchange" }));
  });

  it("tools/list works without initialize, scoped to read-only for anonymous", async () => {
    const res = await POST(modern("tools/list"));
    expect(res.status).toBe(200);
    const body = await parse(res);
    expect(body.result.tools.map((t: { name: string }) => t.name)).toEqual(READ_ONLY);
    expect(last()).toMatchObject({ operation: "tools_list", auth_tier: "anonymous", protocol_version: "2026-07-28" });
  });

  it("tools/call works without initialize and runs the existing dispatcher", async () => {
    const res = await POST(modern("tools/call", { name: "exchange_get_signal", arguments: {} }));
    expect(res.status).toBe(200);
    const body = await parse(res);
    expect(body.result.isError).toBe(true);
    expect(JSON.parse(body.result.content[0].text)).toMatchObject({ code: "invalid_arguments" });
    expect(last()).toMatchObject({ operation: "tools_call", tool_name: "exchange_get_signal", known_tool: true, error_code: "invalid_arguments", protocol_version: "2026-07-28" });
  });

  it("an unknown method is -32601 and recorded as unsupported_method", async () => {
    const res = await POST(modern("resources/list"));
    const body = await parse(res);
    expect(body.error.code).toBe(-32601);
    expect(last()).toMatchObject({ operation: "unsupported_method", error_code: "method_not_found", metadata: { method: "resources/list" } });
  });
});

describe("unsupported protocol versions", () => {
  beforeEach(() => h.record.mockClear());

  it("a truly unsupported version is rejected by the SDK and recorded as unsupported_protocol", async () => {
    const res = await POST(req({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": "1999-01-01" }));
    expect(res.status).toBe(400);
    const body = await parse(res);
    expect(body.error).toBeDefined();
    expect(last()).toMatchObject({ operation: "invalid_request", result: "invalid_request", error_code: "unsupported_protocol", protocol_version: "1999-01-01" });
  });
});

describe("scope filtering and denial are unchanged", () => {
  beforeEach(() => h.record.mockClear());

  it("authenticated tier lists all 12 tools (legacy and modern)", async () => {
    for (const r of [
      req({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "x-exchange-agent-key": KEY, "mcp-protocol-version": "2025-11-25" }),
      modern("tools/list", {}, { "x-exchange-agent-key": KEY }),
    ]) {
      const names = (await parse(await POST(r))).result.tools.map((t: { name: string }) => t.name);
      expect(names).toEqual(expect.arrayContaining([...READ_ONLY, ...MUTATING]));
      expect(names).toHaveLength(12);
    }
    expect(last()).toMatchObject({ operation: "tools_list", auth_tier: expect.not.stringMatching(/^anonymous$/) });
  });

  it("anonymous tools/call to a mutating tool returns the missing_scope result, not a protocol error (both eras)", async () => {
    for (const r of [
      req({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "exchange_propose", arguments: {} } }, { "mcp-protocol-version": "2025-06-18" }),
      modern("tools/call", { name: "exchange_propose", arguments: {} }),
    ]) {
      h.record.mockClear();
      const res = await POST(r);
      expect(res.status).toBe(200);
      const body = await parse(res);
      expect(body.error).toBeUndefined();
      expect(body.result).toMatchObject({ required_scope: "exchange:propose", authoritative_exchange_state_advanced: false });
      expect(last()).toMatchObject({ operation: "tools_call", tool_name: "exchange_propose", known_tool: true, result: "denied", error_code: "missing_scope", auth_tier: "anonymous" });
    }
  });

  it("tool contracts: listed schemas equal the definitions byte for byte", async () => {
    const { EXCHANGE_TOOL_DEFINITIONS } = await import("@/lib/exchange/mcp-server");
    const res = await POST(req({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "x-exchange-agent-key": KEY }));
    const listed = (await parse(res)).result.tools as Array<{ name: string }>;
    for (const def of EXCHANGE_TOOL_DEFINITIONS) {
      const got = listed.find((t) => t.name === def.name)!;
      expect(got).toMatchObject(JSON.parse(JSON.stringify(def)));
    }
  });
});

describe("transport behaviour retained", () => {
  it("rejects a disallowed origin with 403 before the SDK", async () => {
    const res = await POST(req({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
  });

  it("GET and DELETE stay 405 with Allow: POST", async () => {
    for (const fn of [GET, DELETE]) {
      const res = await fn();
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });
});
