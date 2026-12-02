// @vitest-environment node
/**
 * __tests__/mcp/cross-server-conformance.test.ts
 *
 * Cross-server MCP protocol conformance matrix (FIX-02).
 *
 * Servers (all invoked in-process through their Next.js route handlers;
 * Supabase, PostHog, Radar, the rate limiter and the Analyst data service are
 * mocked, so nothing touches the network):
 *   sigrank   app/api/mcp/route.ts                        (SDK createMcpHandler)
 *   analyst   app/api/plugins/sigrank/mcp/route.ts        (SDK createMcpHandler)
 *   exchange  app/api/exchange/mcp/route.ts               (SDK createMcpHandler + documented route-side leniency)
 *
 * Eras:
 *   legacy-2025-03-26 / legacy-2025-06-18 / legacy-2025-11-25
 *       initialize -> notifications/initialized -> tools/list -> tools/call
 *   modern-2026-07-28
 *       stateless: no initialize. server/discover, then every request carries the
 *       MCP-Protocol-Version / Mcp-Method / Mcp-Name headers and an
 *       `_meta["io.modelcontextprotocol/protocolVersion"]` envelope claim.
 *   unsupported-version   a protocol version no server speaks
 *   no-version-header     no MCP-Protocol-Version header at all
 *   transport             GET / DELETE / session headers (era independent)
 *
 * Three layers of assertion:
 *   1. SPEC contract: every server must satisfy the same protocol invariants
 *      (JSON-RPC 2.0 shape, status codes, negotiation, 403 on foreign Origin...).
 *   2. PARITY: the observable behaviour signature of each (era, check) must be
 *      identical across servers unless EXPECTED_DIFFERENCES documents why not.
 *      A documented difference pins the EXACT differing fields (`expected`), so
 *      any other divergence fails; stale entries (difference gone) fail too, and
 *      "defect" entries have an it.fails parity test that fails once fixed.
 *   3. TIERS: Exchange has auth tiers; SigRank and Analyst do not. Registry
 *      counts and scope enforcement are asserted per server.
 *
 * ---------------------------------------------------------------------------
 * HOW TO FLIP AFTER THE EXCHANGE SDK MIGRATION (A01 merge):
 *   1. Set `EXCHANGE_SDK_MIGRATED = true` below.
 *      - the `KNOWN_FAILING_UNTIL_MIGRATED` Exchange modern cases switch from
 *        `it.fails` (must currently fail) to ordinary strict tests;
 *      - every EXPECTED_DIFFERENCES entry with `removedByMigration: true` is
 *        dropped, so Exchange must then match the SDK reference exactly.
 *   2. Run `npx vitest run __tests__/mcp/cross-server-conformance.test.ts`.
 *      Any entry still listed in EXPECTED_DIFFERENCES that is no longer a real
 *      difference fails with "stale expected difference": delete it.
 *      Any remaining legitimate difference (Exchange tiers) stays documented.
 *   3. Exchange transport after migration is SDK-owned (SSE for legacy eras,
 *      JSON for modern, SDK error codes), so the Exchange-specific response
 *      shapes recorded here are expected to disappear.
 * ---------------------------------------------------------------------------
 */

import { describe, it, expect, vi, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { writeFileSync } from "node:fs";

// ── Flip switch ─────────────────────────────────────────────────────────────
const EXCHANGE_SDK_MIGRATED = true;

// ── Mocks (no network, no database) ─────────────────────────────────────────
vi.hoisted(() => {
  // Test double for the reference admin key; resolveScopes grants the
  // attempt/propose tier for this value only. Never a real key.
  process.env.EXCHANGE_REFERENCE_ADMIN_KEY = "test-double-exchange-key";
  // Placeholders only: @supabase/supabase-js is mocked below, nothing connects.
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test-double.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-double-service-role";
});
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => {} }));
vi.mock("@/lib/exchange/mcp-observability", () => ({
  recordMcpCall: vi.fn().mockResolvedValue(undefined),
  hashIp: vi.fn().mockReturnValue("test-hash"),
  deriveAuthTier: vi.fn().mockReturnValue("anonymous"),
  deriveAgentIdentity: vi.fn().mockReturnValue(undefined),
}));
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/mcp/posthog", () => ({ posthogMcp: null }));
vi.mock("@/lib/infra/distributed-rate-limit", () => ({
  checkDistributedRateLimit: vi.fn(async () => ({ ok: true, retryAfter: 0, limit: 10, remaining: 9, reset: 60 })),
  distributedRateLimitHeaders: () => ({}),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit", "in"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: null, error: null });
      q.single = q.maybeSingle;
      q.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(r);
      return q;
    },
  }),
}));
// @pluginsradar/analytics is not always installed in worktrees; Radar is analytics only.
vi.mock("@/lib/mcp/plugin/radar", () => ({ radarMcp: null, instrumentPluginRadar: () => {} }));
vi.mock("@/lib/mcp/plugin/service", () => ({
  callPluginTool: async () => ({
    contract_version: "test", status: "error", data: null, provenance: null, warnings: [],
    error: { code: "operator_not_found", message: "stubbed" },
  }),
}));

const mainRoute = await import("@/app/api/mcp/route");
const analystRoute = await import("@/app/api/plugins/sigrank/mcp/route");
const exchangeRoute = await import("@/app/api/exchange/mcp/route");
const { TOOLS } = await import("@/lib/mcp/tools");
const { EXCHANGE_TOOL_DEFINITIONS } = await import("@/lib/exchange/mcp-server");
const contracts = (await import("@/lib/mcp/plugin/contracts.json")).default;

// ── Server table ────────────────────────────────────────────────────────────
type Sid = "sigrank" | "analyst" | "exchange";
type Handler = (req: NextRequest) => Promise<Response> | Response;
interface ServerDef {
  url: string;
  origin: string;
  routes: Partial<Record<"POST" | "GET" | "DELETE", Handler>>;
  safeCall: { name: string; arguments: Record<string, unknown> };
  /** Whether the deterministic, network-free anonymous call is expected to succeed or return a tool-level error. */
  safeCallIsToolError: boolean;
  registryNames: string[];
}
const SERVERS: Record<Sid, ServerDef> = {
  sigrank: {
    url: "https://signalaf.com/api/mcp",
    origin: "https://signalaf.com",
    routes: mainRoute as unknown as ServerDef["routes"],
    safeCall: { name: "rank_paste", arguments: { input: 1_251_211, output: 11_296_121, cache_read: 2_555_179_769, cache_write: 128_196_310 } },
    safeCallIsToolError: false,
    registryNames: TOOLS.map((t) => t.name),
  },
  analyst: {
    url: "https://analyst.signalaf.com/api/plugins/sigrank/mcp",
    origin: "https://analyst.signalaf.com",
    routes: analystRoute as unknown as ServerDef["routes"],
    safeCall: { name: "get_operator", arguments: { operator: "nobody" } }, // data service stubbed: tool-level error
    safeCallIsToolError: true,
    registryNames: contracts.tools.map((t) => t.name),
  },
  exchange: {
    url: "https://signalaf.com/api/exchange/mcp",
    origin: "https://signalaf.com",
    routes: exchangeRoute as unknown as ServerDef["routes"],
    safeCall: { name: "exchange_discover_domain", arguments: {} }, // missing domain: rejected before any DNS/network
    safeCallIsToolError: true,
    // anonymous tier = read-only tools
    registryNames: EXCHANGE_TOOL_DEFINITIONS.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name),
  },
};
const SIDS = Object.keys(SERVERS) as Sid[];

// ── Wire helpers ────────────────────────────────────────────────────────────
interface Obs {
  status: number;
  ct: "json" | "sse" | "text" | "none";
  pvHeader: string | null;
  sessionHeader: string | null;
  json: any; // first JSON-RPC message in the body (array for batch responses), undefined when not JSON
  all: any[]; // every JSON-RPC message in the body (all SSE events, or the elements of a batch array)
  text: string;
}

async function send(sid: Sid, body: unknown, headers: Record<string, string | undefined> = {}, method: "POST" | "GET" | "DELETE" = "POST"): Promise<Obs> {
  const s = SERVERS[sid];
  // An explicit `undefined` removes a default header (used to probe a missing Accept).
  const merged: Record<string, string | undefined> = { "content-type": "application/json", accept: "application/json, text/event-stream", origin: s.origin, ...headers };
  const req = new NextRequest(s.url, {
    method,
    headers: Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as Record<string, string>,
    ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  const res = await s.routes[method]!(req);
  const text = (await res.text()).trim();
  let json: any;
  let all: any[];
  try {
    if (text.startsWith("{") || text.startsWith("[")) { json = JSON.parse(text); all = Array.isArray(json) ? json : [json]; }
    else {
      const data = text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6));
      if (data.length) json = JSON.parse(data[0]);
      all = data.map((d) => JSON.parse(d)).flatMap((m) => (Array.isArray(m) ? m : [m]));
    }
  } catch { json = undefined; all = []; }
  const ctRaw = res.headers.get("content-type") ?? "";
  const ct = ctRaw.includes("event-stream") ? "sse" : ctRaw.includes("json") ? "json" : ctRaw ? "text" : "none";
  return { all, status: res.status, ct, pvHeader: res.headers.get("mcp-protocol-version"), sessionHeader: res.headers.get("mcp-session-id"), json, text: text.slice(0, 160) };
}

const rpc = (method: string, params?: unknown, id: number | string = 1) => ({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
const MODERN = "2026-07-28";
const modernMeta = (v = MODERN) => ({ "io.modelcontextprotocol/protocolVersion": v, "io.modelcontextprotocol/clientCapabilities": {} });
const modernRpc = (method: string, params: Record<string, unknown> = {}, id = 1, v = MODERN) => ({ jsonrpc: "2.0", id, method, params: { ...params, _meta: modernMeta(v) } });
const modernHeaders = (method?: string, name?: string, v = MODERN) => ({
  "mcp-protocol-version": v, ...(method ? { "mcp-method": method } : {}), ...(name ? { "mcp-name": name } : {}),
});
const initParams = (v: string) => ({ protocolVersion: v, capabilities: {}, clientInfo: { name: "conformance", version: "1" } });

// ── Probes: era -> check -> observation ─────────────────────────────────────
type Probe = (sid: Sid) => Promise<Obs>;
const LEGACY_VERSIONS = ["2025-03-26", "2025-06-18", "2025-11-25"] as const;

/** Run initialize and return the follow-up headers a legacy client would send. */
async function legacyHandshake(sid: Sid, v: string): Promise<{ init: Obs; headers: Record<string, string> }> {
  const init = await send(sid, rpc("initialize", initParams(v)));
  const negotiated = init.json?.result?.protocolVersion ?? v;
  return { init, headers: { "mcp-protocol-version": negotiated, ...(init.sessionHeader ? { "mcp-session-id": init.sessionHeader } : {}) } };
}

const PROBES: Record<string, Record<string, Probe>> = {};
for (const v of LEGACY_VERSIONS) {
  PROBES[`legacy-${v}`] = {
    initialize: async (sid) => (await legacyHandshake(sid, v)).init,
    initialized: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, { jsonrpc: "2.0", method: "notifications/initialized" }, headers); },
    tools_list: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, rpc("tools/list", undefined, 2), headers); },
    tools_call_anon: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, rpc("tools/call", SERVERS[sid].safeCall, 3), headers); },
    ping: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, rpc("ping", undefined, 4), headers); },
    malformed_json: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, "{not json", headers); },
    invalid_envelope: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, { foo: 1 }, headers); },
    batch: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, [rpc("tools/list", undefined, 1), rpc("ping", undefined, 2)], headers); },
    foreign_origin: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, rpc("tools/list"), { ...headers, origin: "https://evil.example" }); },
    // Accept handling: the SDK transport wants both media types (406 otherwise); Exchange deliberately keeps serving such clients.
    accept_none: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, rpc("tools/list", undefined, 2), { ...headers, accept: undefined }); },
    accept_json_only: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, rpc("tools/list", undefined, 2), { ...headers, accept: "application/json" }); },
    accept_sse_only: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, rpc("tools/list", undefined, 2), { ...headers, accept: "text/event-stream" }); },
    wrong_content_type: async (sid) => { const { headers } = await legacyHandshake(sid, v); return send(sid, rpc("tools/list", undefined, 2), { ...headers, "content-type": "text/plain" }); },
  };
}
PROBES["modern-2026-07-28"] = {
  discover: (sid) => send(sid, modernRpc("server/discover"), modernHeaders("server/discover")),
  tools_list: (sid) => send(sid, modernRpc("tools/list"), modernHeaders("tools/list")),
  tools_call_anon: (sid) => send(sid, modernRpc("tools/call", SERVERS[sid].safeCall), modernHeaders("tools/call", SERVERS[sid].safeCall.name)),
  malformed_json: (sid) => send(sid, "{not json", modernHeaders()),
  invalid_envelope: (sid) => send(sid, rpc("tools/list"), modernHeaders("tools/list")), // modern header, no _meta claim
  unsupported_meta_version: (sid) => send(sid, modernRpc("tools/list", {}, 1, "2099-01-01"), modernHeaders("tools/list")),
  batch: (sid) => send(sid, [modernRpc("tools/list", {}, 1), modernRpc("ping", {}, 2)], modernHeaders()),
  foreign_origin: (sid) => send(sid, modernRpc("tools/list"), { ...modernHeaders("tools/list"), origin: "https://evil.example" }),
  header_mismatch: (sid) => send(sid, modernRpc("tools/list"), modernHeaders("tools/call")), // Mcp-Method header disagrees with the body
  missing_envelope: (sid) => send(sid, rpc("tools/list"), { "mcp-protocol-version": MODERN }), // header only, no _meta claim, no Mcp-Method
  envelope_without_header: (sid) => send(sid, modernRpc("tools/list"), {}), // _meta claim, no MCP-Protocol-Version header
  wrong_content_type: (sid) => send(sid, modernRpc("tools/list"), { ...modernHeaders("tools/list"), "content-type": "text/plain" }),
  accept_none: (sid) => send(sid, modernRpc("tools/list"), { ...modernHeaders("tools/list"), accept: undefined }),
  accept_json_only: (sid) => send(sid, modernRpc("tools/list"), { ...modernHeaders("tools/list"), accept: "application/json" }),
};
PROBES["unsupported-version"] = {
  tools_list_header: (sid) => send(sid, rpc("tools/list"), { "mcp-protocol-version": "1999-01-01" }),
  initialize_version: (sid) => send(sid, rpc("initialize", initParams("1999-01-01"))),
};
PROBES["no-version-header"] = {
  tools_list: (sid) => send(sid, rpc("tools/list")),
  tools_call_anon: (sid) => send(sid, rpc("tools/call", SERVERS[sid].safeCall, 3)),
};
PROBES["transport"] = {
  get: (sid) => send(sid, "", {}, "GET"),
  delete: (sid) => send(sid, "", {}, "DELETE"),
};

const cache = new Map<string, Promise<Obs>>();
const observe = (sid: Sid, era: string, check: string): Promise<Obs> => {
  const k = `${sid}|${era}|${check}`;
  if (!cache.has(k)) cache.set(k, PROBES[era][check](sid));
  return cache.get(k)!;
};

// Optional matrix dump (used to produce the BEFORE matrix in the remediation report).
afterAll(async () => {
  if (!process.env.MATRIX_DUMP) return;
  const out: Record<string, unknown> = {};
  for (const sid of SIDS) for (const era of Object.keys(PROBES)) for (const check of Object.keys(PROBES[era])) {
    const o = await observe(sid, era, check);
    out[`${sid}|${era}|${check}`] = { status: o.status, ct: o.ct, pv: o.pvHeader, session: o.sessionHeader, rpc: summarise(o), sig: signature(o, check) };
  }
  writeFileSync(process.env.MATRIX_DUMP, JSON.stringify(out, null, 1));
});

// ── Normalisation ───────────────────────────────────────────────────────────
function summarise(o: Obs): string {
  const j = o.json;
  if (Array.isArray(j)) return `batch[${j.length}]`;
  if (!j || typeof j !== "object") return `non-json:${o.text.slice(0, 24)}`;
  if (j.error) return `error ${j.error.code}`;
  if (j.result) return `result{${Object.keys(j.result).filter((k) => !["_meta", "resultType", "ttlMs", "cacheScope"].includes(k)).join(",")}}`;
  return "empty-rpc";
}

type SigFields = Record<"status" | "ct" | "pvHeader" | "session" | "rpc", string>;
/** Behaviour signature compared across servers. Intentionally excludes server-specific payload (tool counts, names). */
function sigFields(o: Obs, check: string): SigFields {
  const j = o.json;
  let rpc: string;
  if (Array.isArray(j)) rpc = "array";
  else if (j?.error) rpc = `error:${j.error.code}`;
  else if (j?.result) {
    const r = j.result;
    if (check.startsWith("initialize")) rpc = `result:init negotiated=${typeof r.protocolVersion === "string" ? r.protocolVersion : "?"}`;
    else if (check === "discover") rpc = `result:discover supports2026=${Array.isArray(r.supportedVersions) && r.supportedVersions.includes(MODERN)}`;
    else if (check.startsWith("tools_list")) rpc = `result:tools[${Array.isArray(r.tools)}]`;
    else if (check.startsWith("tools_call")) rpc = `result:content[${Array.isArray(r.content)}]`;
    else rpc = "result";
  } else rpc = o.json === undefined ? "none" : "empty";
  return {
    status: String(o.status), ct: o.ct, pvHeader: o.pvHeader ? "present" : "absent",
    session: o.sessionHeader ? "present" : "absent", rpc,
  };
}
const signature = (o: Obs, check: string) => Object.entries(sigFields(o, check)).map(([k, v]) => `${k}=${v}`).join(" ");

// ── Spec invariants ─────────────────────────────────────────────────────────
function expectJsonRpcShape(o: Obs, id?: number | string | null) {
  expect(["json", "sse"], `content-type ${o.ct}`).toContain(o.ct);
  const j = o.json;
  expect(j && typeof j === "object" && !Array.isArray(j), `JSON-RPC object: ${o.text}`).toBe(true);
  expect(j.jsonrpc).toBe("2.0");
  const hasResult = "result" in j, hasError = "error" in j;
  expect(hasResult !== hasError, "exactly one of result/error").toBe(true);
  if (hasError) {
    expect(Number.isInteger(j.error.code)).toBe(true);
    expect(typeof j.error.message).toBe("string");
  }
  if (id !== undefined) expect(j.id ?? null).toBe(id);
}
const expectRpcError = (o: Obs, statuses: number[]) => {
  expect(statuses, `status ${o.status}`).toContain(o.status);
  expectJsonRpcShape(o);
  expect(o.json.error, o.text).toBeDefined();
};
const expectToolsList = (o: Obs, sid: Sid) => {
  expect(o.status).toBe(200);
  expectJsonRpcShape(o, o.json?.id);
  const tools = o.json.result.tools as Array<Record<string, any>>;
  expect(Array.isArray(tools)).toBe(true);
  expect(tools.map((t) => t.name).sort(), `${sid} tools/list vs registry`).toEqual([...SERVERS[sid].registryNames].sort());
  for (const t of tools) {
    expect(typeof t.name).toBe("string");
    expect(typeof t.description).toBe("string");
    expect(t.inputSchema?.type).toBe("object");
  }
};
const expectToolCall = (o: Obs, sid: Sid) => {
  expect(o.status).toBe(200);
  expectJsonRpcShape(o);
  expect(Array.isArray(o.json.result.content)).toBe(true);
  expect(o.json.result.content[0].type).toBe("text");
  expect(Boolean(o.json.result.isError)).toBe(SERVERS[sid].safeCallIsToolError);
};

type Spec = (o: Obs, sid: Sid, era: string) => void;
const specLegacy = (v: string): Record<string, Spec> => ({
  initialize: (o) => {
    expect(o.status).toBe(200);
    expectJsonRpcShape(o, 1);
    const r = o.json.result;
    // Negotiation: a server may answer with a different version it supports, never a newer one.
    expect(["2025-03-26", "2025-06-18", "2025-11-25"]).toContain(r.protocolVersion);
    expect(r.protocolVersion <= v, `negotiated ${r.protocolVersion} must not exceed requested ${v}`).toBe(true);
    expect(r.capabilities?.tools).toBeDefined();
    expect(typeof r.serverInfo?.name).toBe("string");
  },
  initialized: (o) => { expect(o.status).toBe(202); expect(o.text).toBe(""); },
  tools_list: (o, sid) => expectToolsList(o, sid),
  tools_call_anon: (o, sid) => expectToolCall(o, sid),
  ping: (o) => { expect(o.status).toBe(200); expectJsonRpcShape(o, 4); expect(o.json.result).toEqual({}); },
  malformed_json: (o) => { expectRpcError(o, [400]); expect(o.json.error.code).toBe(-32700); },
  invalid_envelope: (o) => { expectRpcError(o, [400]); expect(o.json.error.code).toBe(-32600); },
  // 2025-03-26 REQUIRES receivers to accept JSON-RPC batches (answer 200 with the responses). 2025-06-18 and 2025-11-25
  // removed batching: a receiver may reject it with a clean 400, and the SDK transport (the reference here) is lenient.
  batch: (o) => {
    if (v === "2025-03-26") {
      expect(o.status, `2025-03-26 batches must be answered: ${o.text}`).toBe(200);
      expect(o.all.map((m) => m.id).sort(), "one response per batched request").toEqual([1, 2]);
      for (const m of o.all) { expect(m.jsonrpc).toBe("2.0"); expect(m.result, JSON.stringify(m)).toBeDefined(); }
    } else {
      expect([200, 400]).toContain(o.status);
      if (o.status === 400) expectJsonRpcShape(o); else expect(o.json).toBeDefined();
    }
  },
  foreign_origin: (o) => { expect(o.status).toBe(403); },
  wrong_content_type: (o) => { expectRpcError(o, [415]); },
});
const SPEC: Record<string, Record<string, Spec>> = {
  "legacy-2025-03-26": specLegacy("2025-03-26"),
  "legacy-2025-06-18": specLegacy("2025-06-18"),
  "legacy-2025-11-25": specLegacy("2025-11-25"),
  "modern-2026-07-28": {
    discover: (o) => {
      expect(o.status).toBe(200);
      expectJsonRpcShape(o, 1);
      expect(o.json.result.supportedVersions).toContain(MODERN);
      expect(o.json.result.capabilities?.tools).toBeDefined();
    },
    tools_list: (o, sid) => expectToolsList(o, sid),
    tools_call_anon: (o, sid) => expectToolCall(o, sid),
    malformed_json: (o) => { expectRpcError(o, [400]); expect(o.json.error.code).toBe(-32700); },
    invalid_envelope: (o) => { expectRpcError(o, [400]); },
    // A _meta protocolVersion that disagrees with the MCP-Protocol-Version header is a header/body mismatch (-32020),
    // not -32022: the unsupported-version error is only raised when header and envelope agree on an unknown version.
    unsupported_meta_version: (o) => { expectRpcError(o, [400]); expect(o.json.error.code).toBe(-32020); },
    header_mismatch: (o) => { expectRpcError(o, [400]); expect(o.json.error.code).toBe(-32020); },
    missing_envelope: (o) => { expectRpcError(o, [400]); expect(o.json.error.code).toBe(-32602); },
    envelope_without_header: (o) => { expectRpcError(o, [400]); expect(o.json.error.code).toBe(-32020); },
    wrong_content_type: (o) => { expectRpcError(o, [415]); },
    accept_none: (o, sid) => expectToolsList(o, sid), // the SDK modern leg answers JSON regardless of Accept
    accept_json_only: (o, sid) => expectToolsList(o, sid),
    batch: (o) => { expectRpcError(o, [400]); }, // stateless era is single-message
    foreign_origin: (o) => { expect(o.status).toBe(403); },
  },
  "unsupported-version": {
    tools_list_header: (o) => { expectRpcError(o, [400]); },
    // initialize negotiates down instead of failing (spec lifecycle).
    initialize_version: (o) => { expect(o.status).toBe(200); expectJsonRpcShape(o); expect(["2025-03-26", "2025-06-18", "2025-11-25"]).toContain(o.json.result.protocolVersion); },
  },
  "no-version-header": {
    tools_list: (o, sid) => expectToolsList(o, sid), // spec: absent header => assume 2025-03-26
    tools_call_anon: (o, sid) => expectToolCall(o, sid),
  },
  transport: {
    get: (o) => { expect([405, 200]).toContain(o.status); if (o.status === 405) expect(o.sessionHeader).toBeNull(); },
    delete: (o) => { expect([405, 200]).toContain(o.status); },
  },
};

/** Checks expected to fail today for Exchange (the hand-rolled route cannot speak the modern era). */
const EXCHANGE_MODERN_BUG = new Set(["discover", "tools_list", "tools_call_anon"]);
const KNOWN_FAILING_UNTIL_MIGRATED = (sid: Sid, era: string, check: string) =>
  (!EXCHANGE_SDK_MIGRATED && sid === "exchange" && era === "modern-2026-07-28" && EXCHANGE_MODERN_BUG.has(check)) ||
  // Tracked defect (app/api/mcp/route.ts, outside the protocol fix round): /api/mcp rejects the 2025-03-26 batch the spec requires it to answer.
  // it.fails: passes while the defect exists, fails (=> delete this line) once it is fixed.
  (sid === "sigrank" && era === "legacy-2025-03-26" && check === "batch");

describe("cross-server conformance: spec contract per server x era x check", () => {
  for (const era of Object.keys(SPEC)) {
    for (const check of Object.keys(SPEC[era])) {
      for (const sid of SIDS) {
        const known = KNOWN_FAILING_UNTIL_MIGRATED(sid, era, check);
        // it.fails: the case MUST still fail until EXCHANGE_SDK_MIGRATED is flipped; a pass means the bug was fixed.
        const run = known ? it.fails : it;
        run(`${sid} | ${era} | ${check}${known ? " [EXPECTED FAIL until EXCHANGE_SDK_MIGRATED]" : ""}`, async () => {
          SPEC[era][check](await observe(sid, era, check), sid, era);
        });
      }
    }
  }
});

// ── Parity + documented differences ─────────────────────────────────────────
interface Difference {
  /** Why the servers legitimately (or knowingly) diverge. */
  why: string;
  kind: "legitimate" | "defect";
  /**
   * The EXACT signature fields that differ from the reference, with the values
   * the server must have. Every other field must equal the reference, so any
   * other divergence (e.g. status 400 -> 500) fails the suite. Required for
   * every active entry. A "defect" additionally has an it.fails parity test: it
   * keeps the defect visible and fails as soon as the defect is fixed.
   */
  expected?: Partial<SigFields>;
  /** true: the difference disappears once Exchange is on the SDK, so it is dropped when EXCHANGE_SDK_MIGRATED. */
  removedByMigration?: boolean;
}
/**
 * key = `${server}|${era}|${check}`. The reference is `analyst`: its route hands the raw request straight to the
 * SDK (createMcpHandler), so it is the cleanest statement of what the SDK does. `sigrank` is also SDK-backed but
 * parses the body itself first (to bridge legacy Exchange tool calls), which changes error framing.
 * Keys with era `tiers` document permanent, intentional behavioural differences that are asserted by the
 * tier tests below rather than by signature comparison.
 */
const EXPECTED_DIFFERENCES: Record<string, Difference> = {};
const diff = (sid: Sid, era: string, check: string, d: Difference) => { EXPECTED_DIFFERENCES[`${sid}|${era}|${check}`] = d; };
const PREPARSE = "/api/mcp reads and JSON-parses the body in route code before delegating to the SDK (needed to bridge legacy Exchange tool calls), so malformed/invalid bodies get hand-rolled framing (MCP-Protocol-Version header) instead of SDK framing. Status and JSON-RPC codes agree.";
const EX_PREPARSE = "Exchange route reads and parses the body before delegating to the SDK (lifecycle/rejection telemetry, bounded body read), so malformed/invalid bodies keep the pre-migration hand-rolled framing (MCP-Protocol-Version response header). Status and JSON-RPC code agree with the SDK.";
const EX_INIT_HEADER = "Exchange restores the pre-migration MCP-Protocol-Version response header on initialize (the negotiated version taken from the SDK's own result); the SDK does not send it. Body, status and negotiation are the SDK's.";
const PV = { pvHeader: "present" } as const;
for (const v of LEGACY_VERSIONS) {
  const era = `legacy-${v}`;
  diff("sigrank", era, "malformed_json", { kind: "legitimate", expected: PV, why: PREPARSE });
  diff("sigrank", era, "invalid_envelope", { kind: "legitimate", expected: PV, why: PREPARSE });
  diff("sigrank", era, "batch", {
    kind: "defect",
    expected: { status: "400", ct: "json", pvHeader: "present", rpc: "error:-32600" },
    why: "/api/mcp rejects every JSON array with -32600 in its own pre-parse (it assumes a single message); the SDK (Analyst, and now Exchange) answers the batch. Tracked defect in app/api/mcp/route.ts, outside the protocol fix-round scope.",
  });
  diff("exchange", era, "initialize", { kind: "legitimate", expected: PV, why: EX_INIT_HEADER });
  diff("exchange", era, "malformed_json", { kind: "legitimate", expected: PV, why: EX_PREPARSE });
  diff("exchange", era, "invalid_envelope", { kind: "legitimate", expected: PV, why: EX_PREPARSE });
}
diff("sigrank", "modern-2026-07-28", "malformed_json", { kind: "legitimate", expected: PV, why: PREPARSE });
diff("sigrank", "modern-2026-07-28", "batch", { kind: "legitimate", expected: PV, why: PREPARSE });
diff("exchange", "modern-2026-07-28", "malformed_json", { kind: "legitimate", expected: PV, why: EX_PREPARSE });
diff("exchange", "unsupported-version", "initialize_version", { kind: "legitimate", expected: PV, why: EX_INIT_HEADER });
const EX_ACCEPT = "Exchange keeps serving clients that do not offer BOTH application/json and text/event-stream (curl, health probes, older registries), as the pre-migration route did: the route rewrites Accept before the SDK, which would answer 406. A client that did not ask for text/event-stream gets the single SSE frame unwrapped to plain JSON. Deliberate leniency, pinned here and in exchange-sdk-protocol.test.ts.";
for (const v of LEGACY_VERSIONS) {
  const era = `legacy-${v}`;
  diff("exchange", era, "accept_none", { kind: "legitimate", expected: { status: "200", ct: "json", rpc: "result" }, why: EX_ACCEPT });
  diff("exchange", era, "accept_json_only", { kind: "legitimate", expected: { status: "200", ct: "json", rpc: "result" }, why: EX_ACCEPT });
  diff("exchange", era, "accept_sse_only", { kind: "legitimate", expected: { status: "200", ct: "sse", rpc: "result" }, why: EX_ACCEPT });
}
for (const c of ["get", "delete"]) {
  diff("exchange", "transport", c, {
    kind: "legitimate",
    expected: { ct: "text", rpc: "none" },
    why: "Preserved pre-migration behaviour: Exchange answers 405 text/plain with Allow: POST (no SSE stream offered); the SDK answers 405 with a JSON-RPC error body. Same status.",
  });
}
// Permanent, intentional differences (asserted by the tier tests, not by signature comparison).
diff("exchange", "tiers", "tool_visibility", { kind: "legitimate", why: "Exchange has auth tiers: anonymous tools/list shows only read-only tools; a valid agent/proposer key (resolveScopes) adds the mutation tools. SigRank and Analyst have no tiers." });
diff("exchange", "tiers", "scope_enforcement", { kind: "legitimate", why: "Exchange enforces exchange:attempt / exchange:propose at tools/call time (enforceScopeForCall); the denial is a result object naming the missing scope." });
diff("analyst", "tiers", "read_only", { kind: "legitimate", why: "Analyst is a public read-only server: no mutation tools exist and no key changes the tool list." });
diff("sigrank", "tiers", "exchange_bridge", { kind: "legitimate", why: "SigRank keeps a deprecated bridge that dispatches Exchange tool names with the same scope enforcement; they are not advertised in tools/list (removal 2026-12-31)." });

const REFERENCE: Sid = "analyst";
const activeDifference = (key: string) => {
  const d = EXPECTED_DIFFERENCES[key];
  return d && !(EXCHANGE_SDK_MIGRATED && d.removedByMigration) ? d : undefined;
};

describe("cross-server parity: identical contract => identical behaviour (reference: analyst = pure SDK passthrough)", () => {
  for (const era of Object.keys(PROBES)) {
    for (const check of Object.keys(PROBES[era])) {
      for (const sid of SIDS.filter((s) => s !== REFERENCE)) {
        const key = `${sid}|${era}|${check}`;
        const d = activeDifference(key);
        it(`${key}${d ? ` [documented ${d.kind} difference]` : ""}`, async () => {
          const ref = sigFields(await observe(REFERENCE, era, check), check);
          const got = sigFields(await observe(sid, era, check), check);
          if (d) {
            expect(d.expected, `${key}: an active difference must pin the exact differing fields (expected)`).toBeDefined();
            // Exact: only the documented fields differ, and they carry the documented values.
            expect(got, `${key}: behaviour is not exactly "reference + documented difference"`).toEqual({ ...ref, ...d.expected });
            expect(got, `stale expected difference ${key}: behaviour now matches the SDK reference; delete the entry`).not.toEqual(ref);
          } else {
            expect(got, `unexpected divergence from the SDK reference for ${key}; fix it or document it in EXPECTED_DIFFERENCES`).toEqual(ref);
          }
        });
        if (d?.kind === "defect") {
          // Must fail while the defect exists; passes (=> suite fails) once it is fixed, forcing the entry to be removed.
          it.fails(`${key} [defect still present: parity with the SDK reference]`, async () => {
            expect(sigFields(await observe(sid, era, check), check)).toEqual(sigFields(await observe(REFERENCE, era, check), check));
          });
        }
      }
    }
  }
  it("every EXPECTED_DIFFERENCES entry names a real probe and carries a justification", () => {
    for (const [key, d] of Object.entries(EXPECTED_DIFFERENCES)) {
      const [sid, era, check] = key.split("|");
      expect(SIDS, key).toContain(sid);
      if (era !== "tiers") expect(PROBES[era]?.[check], key).toBeDefined();
      expect(d.why.length, key).toBeGreaterThan(20);
    }
  });
});

// ── Registries, session headers, tiers ──────────────────────────────────────
describe("tool registries and session semantics", () => {
  it("tool counts: sigrank=TOOLS, analyst=contracts, exchange anonymous=read-only subset", async () => {
    for (const sid of SIDS) {
      const o = await observe(sid, "legacy-2025-06-18", "tools_list");
      expect(o.json.result.tools.length, sid).toBe(SERVERS[sid].registryNames.length);
    }
    expect(SERVERS.exchange.registryNames.length).toBeLessThan(EXCHANGE_TOOL_DEFINITIONS.length);
  });
  it("no server issues an Mcp-Session-Id (stateless deployment); none of them claims one", async () => {
    for (const sid of SIDS) for (const era of Object.keys(PROBES)) for (const check of Object.keys(PROBES[era])) {
      expect((await observe(sid, era, check)).sessionHeader, `${sid} ${era} ${check}`).toBeNull();
    }
  });
});

const KEY_HEADER = { "x-exchange-agent-key": "test-double-exchange-key" };
const BAD_KEY_HEADER = { "x-exchange-agent-key": "not-a-valid-key" };
const MUTATING = ["exchange_propose", "exchange_create_attempt", "exchange_submit_attempt", "exchange_create_proposal_from_attempt"];
const toolNames = (o: Obs) => (o.json?.result?.tools ?? []).map((t: any) => t.name).sort();

describe("auth tiers: anonymous vs authenticated discovery and scope enforcement", () => {
  const listLegacy = (sid: Sid, extra: Record<string, string>) => send(sid, rpc("tools/list", undefined, 2), { "mcp-protocol-version": "2025-06-18", ...extra });
  const listModern = (sid: Sid, extra: Record<string, string>) => send(sid, modernRpc("tools/list"), { ...modernHeaders("tools/list"), ...extra });
  const callLegacy = (sid: Sid, name: string, extra: Record<string, string>) => send(sid, rpc("tools/call", { name, arguments: {} }, 3), { "mcp-protocol-version": "2025-06-18", ...extra });

  it("exchange legacy: anonymous sees only read-only tools; valid test-double key sees all; invalid key sees only read-only", async () => {
    const anon = toolNames(await listLegacy("exchange", {}));
    expect(anon).toEqual([...SERVERS.exchange.registryNames].sort());
    for (const m of MUTATING) expect(anon).not.toContain(m);
    expect(toolNames(await listLegacy("exchange", KEY_HEADER))).toEqual(EXCHANGE_TOOL_DEFINITIONS.map((t) => t.name).sort());
    expect(toolNames(await listLegacy("exchange", BAD_KEY_HEADER))).toEqual(anon);
  });
  it("exchange legacy: scope enforced at call time, not just list time", async () => {
    const denied = await callLegacy("exchange", "exchange_propose", {});
    expect(denied.status).toBe(200);
    // Observed contract: the denial is a *result* object (no isError, no JSON-RPC error) naming the missing scope.
    expect(JSON.stringify(denied.json.result)).toContain("exchange:propose");
    expect(denied.json.result.authoritative_exchange_state_advanced).toBe(false);
    const attemptDenied = await callLegacy("exchange", "exchange_create_attempt", {});
    expect(JSON.stringify(attemptDenied.json.result)).toContain("exchange:attempt");
    // With the test-double key the scope check passes and the handler itself rejects the empty arguments.
    const allowed = await callLegacy("exchange", "exchange_propose", KEY_HEADER);
    expect(JSON.stringify(allowed.json.result)).not.toContain("Missing required scope");
  });
  it("sigrank and analyst have no tiers: an Exchange key changes nothing about discovery", async () => {
    for (const sid of ["sigrank", "analyst"] as Sid[]) {
      const anon = toolNames(await listLegacy(sid, {}));
      expect(toolNames(await listLegacy(sid, KEY_HEADER)), sid).toEqual(anon);
      expect(anon, sid).toEqual([...SERVERS[sid].registryNames].sort());
      for (const m of MUTATING) expect(anon, sid).not.toContain(m);
    }
  });
  it("sigrank legacy Exchange bridge enforces the same scope as the Exchange route (anonymous denied)", async () => {
    const o = await callLegacy("sigrank", "exchange_propose", {});
    expect(JSON.stringify(o.json.result)).toContain("exchange:propose");
  });
  it("analyst is read-only: no mutation tool is advertised and an Exchange mutation name is not callable", async () => {
    const names = toolNames(await listLegacy("analyst", KEY_HEADER));
    expect(names.some((n: string) => /propose|create|submit|write|delete/.test(n))).toBe(false);
    const o = await callLegacy("analyst", "exchange_propose", KEY_HEADER);
    const isRejected = Boolean(o.json?.error) || o.json?.result?.isError === true;
    expect(isRejected, o.text).toBe(true);
  });

  // Modern era tiers: Exchange cannot answer these until it is on the SDK.
  const tierRun = EXCHANGE_SDK_MIGRATED ? it : it.fails;
  tierRun("exchange modern: anonymous vs keyed tools/list tiers hold [EXPECTED FAIL until EXCHANGE_SDK_MIGRATED]", async () => {
    const anon = toolNames(await listModern("exchange", {}));
    expect(anon).toEqual([...SERVERS.exchange.registryNames].sort());
    expect(toolNames(await listModern("exchange", KEY_HEADER))).toEqual(EXCHANGE_TOOL_DEFINITIONS.map((t) => t.name).sort());
  });
  it("sigrank and analyst modern: key header is ignored (no tiers)", async () => {
    for (const sid of ["sigrank", "analyst"] as Sid[]) {
      expect(toolNames(await listModern(sid, KEY_HEADER)), sid).toEqual(toolNames(await listModern(sid, {})));
    }
  });
});

describe("correction item 1: discovery telemetry by era (SigRank and Exchange)", () => {
  it("a successful 2026-07-28 server/discover is recorded as server_discover on both servers, never as initialize/tools_list", async () => {
    const { recordMcpCall } = await import("@/lib/exchange/mcp-observability");
    const rec = vi.mocked(recordMcpCall);
    for (const sid of ["sigrank", "exchange"] as const) {
      rec.mockClear();
      const o = await send(sid, modernRpc("server/discover"), modernHeaders("server/discover"));
      expect(o.status, sid).toBe(200);
      const ops = rec.mock.calls.map((c) => (c[0] as { operation: string }).operation);
      expect(ops, sid).toContain("server_discover");
      expect(ops, sid).not.toContain("initialize");
      expect(ops, sid).not.toContain("tools_list");
    }
  });
  it("legacy initialize keeps its historical operation name", async () => {
    const { recordMcpCall } = await import("@/lib/exchange/mcp-observability");
    const rec = vi.mocked(recordMcpCall);
    for (const sid of ["sigrank", "exchange"] as const) {
      rec.mockClear();
      await send(sid, rpc("initialize", initParams("2025-06-18")), { "mcp-protocol-version": "2025-06-18" });
      const ops = rec.mock.calls.map((c) => (c[0] as { operation: string }).operation);
      expect(ops, sid).toContain("initialize");
      expect(ops, sid).not.toContain("server_discover");
    }
  });
});
