// @vitest-environment node
/**
 * Contract-drift guard. Every public statement about the MCP servers (registry
 * manifests, /.well-known cards, agents.md, llms.txt, /mcp page) must match the
 * runtime: the tool registries in code, the protocol versions the SDK serves,
 * the transport URLs of the real routes, and the Exchange auth tiers.
 * Extends remote-tool-count.test.ts rather than duplicating it.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { createMcpHandler, Server, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/server";

vi.mock("@/lib/exchange/mcp-observability", async (orig) => ({
  ...(await orig<typeof import("@/lib/exchange/mcp-observability")>()),
  recordMcpCall: vi.fn(async () => {}),
}));

import { TOOLS, REMOTE_TOOL_COUNT } from "@/lib/mcp/tools";
import { SITE_ORIGIN } from "@/lib/seo";
import {
  EXCHANGE_TOOL_DEFINITIONS,
  filterExchangeToolsByScope,
  type ExchangeScope,
} from "@/lib/exchange/mcp-server";
import { requiredScopeForTool } from "@/lib/exchange/mcp-tools";
import {
  MCP_ADVERTISED_PROTOCOL_VERSIONS,
  MCP_LEGACY_PROTOCOL_VERSIONS,
  MCP_SERVED_UNADVERTISED_PROTOCOL_VERSIONS,
  MCP_STATELESS_PROTOCOL_VERSION,
  MCP_LATEST_PROTOCOL_VERSION,
  EXCHANGE_ANONYMOUS_TOOLS,
  EXCHANGE_KEY_GATED_TOOLS,
} from "@/lib/mcp/contract";
import * as mcpCard from "@/app/.well-known/mcp.json/route";
import * as exchangeCard from "@/app/.well-known/exchange-mcp.json/route";
import * as agentCard from "@/app/.well-known/agent-card.json/route";
import * as agentJson from "@/app/.well-known/agent.json/route";
import * as apiCatalog from "@/app/.well-known/api-catalog/route";
import * as acp from "@/app/.well-known/acp.json/route";
import * as agentsMd from "@/app/agents.md/route";

const root = resolve(__dirname, "..", "..");
const readFile = (f: string) => readFileSync(resolve(root, f), "utf8");
const manifest = (n: string) => JSON.parse(readFile(`mcp-registry/${n}.server.json`));
const PUB = "io.modelcontextprotocol.registry/publisher-provided";
const json = async (res: Response) => JSON.parse(await res.text());
const names = (tools: { name: string }[]) => tools.map((t) => t.name);

// Runtime truth ------------------------------------------------------------
const SIGRANK_TOOLS = names(TOOLS as unknown as { name: string }[]);
const exchangeAnonymous = names(filterExchangeToolsByScope(new Set<ExchangeScope>(["exchange:read"])));
const exchangeAll = names(EXCHANGE_TOOL_DEFINITIONS as unknown as { name: string }[]);
const exchangeKeyGated = exchangeAll.filter((n) => requiredScopeForTool(n) !== null);

describe("shared contract constants equal runtime", () => {
  it("Exchange anonymous/key-gated tool constants equal the Exchange registry and scope map", () => {
    expect([...EXCHANGE_ANONYMOUS_TOOLS]).toEqual(exchangeAnonymous);
    expect([...EXCHANGE_KEY_GATED_TOOLS].sort()).toEqual([...exchangeKeyGated].sort());
    expect(exchangeAnonymous.length + exchangeKeyGated.length).toBe(exchangeAll.length);
    expect(exchangeAnonymous).toHaveLength(8);
    expect(exchangeAnonymous).toContain("exchange_how_to_participate");
  });

  it("every legacy version we advertise is accepted by the SDK that serves all three routes", () => {
    for (const v of MCP_LEGACY_PROTOCOL_VERSIONS) expect(SUPPORTED_PROTOCOL_VERSIONS).toContain(v);
  });

  it("SDK-served legacy versions are advertised or explicitly named unadvertised (bidirectional)", () => {
    const served = new Set<string>(SUPPORTED_PROTOCOL_VERSIONS);
    const advertised = new Set<string>(MCP_LEGACY_PROTOCOL_VERSIONS);
    const unadvertised = new Set<string>(MCP_SERVED_UNADVERTISED_PROTOCOL_VERSIONS);
    expect([...served].filter((v) => !advertised.has(v)).sort()).toEqual([...unadvertised].sort());
    for (const v of unadvertised) expect(served.has(v), `${v} is named unadvertised but the SDK no longer serves it`).toBe(true);
    for (const v of advertised) expect(unadvertised.has(v), `${v} cannot be both advertised and unadvertised`).toBe(false);
  });

  const initParams = (v: string) => ({ protocolVersion: v, capabilities: {}, clientInfo: { name: "drift", version: "1" } });
  const rpcOf = async (res: Response) => {
    const text = (await res.text()).trim();
    const frame = text.match(/^data:\s*(.+)$/m);
    return JSON.parse(frame ? frame[1] : text);
  };
  const post = async (route: { POST: (r: never) => Promise<Response> | Response }, url: string, body: unknown, headers: Record<string, string> = {}) =>
    rpcOf(await route.POST(new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", origin: SITE_ORIGIN, ...headers },
      body: JSON.stringify(body),
    }) as never));
  const modernBody = (method: string) => ({
    jsonrpc: "2.0", id: 1, method,
    params: { _meta: { "io.modelcontextprotocol/protocolVersion": MCP_STATELESS_PROTOCOL_VERSION, "io.modelcontextprotocol/clientCapabilities": {} } },
  });

  it("the real Exchange route serves every advertised version (legacy: initialize echoes it; stateless: tools/list)", async () => {
    const exchange = await import("@/app/api/exchange/mcp/route");
    const url = `${SITE_ORIGIN}/api/exchange/mcp`;
    for (const v of MCP_ADVERTISED_PROTOCOL_VERSIONS) {
      if (v === MCP_STATELESS_PROTOCOL_VERSION) {
        const body = await post(exchange, url, modernBody("tools/list"), { "mcp-protocol-version": v, "mcp-method": "tools/list" });
        expect(body.error, `${v}: ${JSON.stringify(body)}`).toBeUndefined();
        expect(body.result.tools.length).toBeGreaterThan(0);
      } else {
        const init = await post(exchange, url, { jsonrpc: "2.0", id: 1, method: "initialize", params: initParams(v) });
        expect(init.result?.protocolVersion, `${v}: ${JSON.stringify(init)}`).toBe(v);
        const list = await post(exchange, url, { jsonrpc: "2.0", id: 2, method: "tools/list" }, { "mcp-protocol-version": v });
        expect(list.result.tools.length).toBeGreaterThan(0);
      }
    }
  });

  it("served-but-unadvertised versions still negotiate on the real Exchange route (documented, not advertised)", async () => {
    const exchange = await import("@/app/api/exchange/mcp/route");
    for (const v of MCP_SERVED_UNADVERTISED_PROTOCOL_VERSIONS) {
      const init = await post(exchange, `${SITE_ORIGIN}/api/exchange/mcp`, { jsonrpc: "2.0", id: 1, method: "initialize", params: initParams(v) });
      expect(init.result?.protocolVersion, `${v}: ${JSON.stringify(init)}`).toBe(v);
    }
  });

  it("the stateless version we advertise is what the SDK server/discover reports", async () => {
    const handler = createMcpHandler(() => new Server({ name: "drift", version: "0" }, { capabilities: { tools: {} } }));
    const res = await handler.fetch(
      new Request("https://signalaf.com/x", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": MCP_STATELESS_PROTOCOL_VERSION, "mcp-method": "server/discover" },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "server/discover",
          params: { _meta: { "io.modelcontextprotocol/protocolVersion": MCP_STATELESS_PROTOCOL_VERSION, "io.modelcontextprotocol/clientCapabilities": {} } },
        }),
      }),
    );
    const body = await json(res);
    expect(body.result.supportedVersions).toContain(MCP_STATELESS_PROTOCOL_VERSION);
  });

  it("advertised list = stateless + legacy, newest first, latest = stateless", () => {
    expect([...MCP_ADVERTISED_PROTOCOL_VERSIONS]).toEqual([MCP_STATELESS_PROTOCOL_VERSION, ...MCP_LEGACY_PROTOCOL_VERSIONS]);
    expect(MCP_LATEST_PROTOCOL_VERSION).toBe(MCP_ADVERTISED_PROTOCOL_VERSIONS[0]);
  });

  it("all three routes are mounted on the SDK handler (so the shared versions apply)", () => {
    for (const f of ["app/api/mcp/route.ts", "app/api/exchange/mcp/route.ts", "app/api/plugins/sigrank/mcp/route.ts"]) {
      expect(readFile(f), f).toContain("createMcpHandler");
    }
  });
});

describe("registry manifests", () => {
  const sig = manifest("sigrank");
  const exc = manifest("contribution-exchange");

  it("remote URLs are the real routes and the routes exist", () => {
    expect(sig.remotes).toEqual([{ type: "streamable-http", url: `${SITE_ORIGIN}/api/mcp` }]);
    expect(exc.remotes).toEqual([{ type: "streamable-http", url: `${SITE_ORIGIN}/api/exchange/mcp` }]);
    expect(existsSync(resolve(root, "app/api/mcp/route.ts"))).toBe(true);
    expect(existsSync(resolve(root, "app/api/exchange/mcp/route.ts"))).toBe(true);
  });

  it("advertised protocol versions equal the shared list (no stale '2025-06-18 only')", () => {
    for (const m of [sig, exc]) expect(m._meta[PUB].protocol_versions).toEqual([...MCP_ADVERTISED_PROTOCOL_VERSIONS]);
  });

  it("sigrank: tools and count equal the tool registry", () => {
    expect(sig._meta[PUB].tools).toEqual(SIGRANK_TOOLS);
    expect(sig._meta[PUB].tool_count).toBe(REMOTE_TOOL_COUNT);
  });

  it("exchange: tools/count = the anonymous (7) list; authenticated-only tools listed separately", () => {
    const p = exc._meta[PUB];
    expect(p.tools).toEqual(exchangeAnonymous);
    expect(p.tool_count).toBe(exchangeAnonymous.length);
    expect([...p.authenticated_only_tools].sort()).toEqual([...exchangeKeyGated].sort());
    expect(p.authenticated_tool_count).toBe(exchangeAll.length);
    expect(p.authentication.required).toBe(false);
  });

  it("exchange auth wording: key headers grant scopes, actor-id grants nothing", () => {
    const auth = exc._meta[PUB].authentication;
    expect(auth.key_headers).toEqual(["x-exchange-agent-key", "x-exchange-proposer-key"]);
    expect(auth.metadata_only_headers).toEqual(["x-exchange-actor-id"]);
    for (const scope of ["exchange:attempt", "exchange:propose"]) {
      expect(auth.scopes[scope], scope).toMatch(/valid registered agent key/i);
      expect(auth.scopes[scope], scope).not.toMatch(/agent or proposer key/i);
      expect(auth.scopes[scope], scope).not.toMatch(/granted when x-exchange-actor-id/i);
    }
    expect(JSON.stringify(exc)).not.toMatch(/Granted when x-exchange-actor-id/);
  });

  it("server_card URLs point at implemented well-known routes", () => {
    expect(sig._meta[PUB].server_card).toBe(`${SITE_ORIGIN}/.well-known/mcp.json`);
    expect(exc._meta[PUB].server_card).toBe(`${SITE_ORIGIN}/.well-known/exchange-mcp.json`);
    expect(existsSync(resolve(root, "app/.well-known/mcp.json/route.ts"))).toBe(true);
    expect(existsSync(resolve(root, "app/.well-known/exchange-mcp.json/route.ts"))).toBe(true);
  });
});

describe("well-known cards", () => {
  it("mcp.json: versions, transport URL, tools equal runtime", async () => {
    const c = await json(await mcpCard.GET());
    expect(c.protocolVersion).toBe(MCP_LATEST_PROTOCOL_VERSION);
    expect(c.supportedProtocolVersions).toEqual([...MCP_ADVERTISED_PROTOCOL_VERSIONS]);
    expect(c.transports.find((t: { type: string }) => t.type === "streamable-http").endpoint).toBe(`${SITE_ORIGIN}/api/mcp`);
    expect(c.tools).toEqual(SIGRANK_TOOLS);
    expect(c.authentication.required).toBe(false);
  });

  it("exchange-mcp.json: versions, transport, tiers, counts and scope wording equal runtime", async () => {
    const c = await json(await exchangeCard.GET());
    expect(c.protocolVersion).toBe(MCP_LATEST_PROTOCOL_VERSION);
    expect(c.supportedProtocolVersions).toEqual([...MCP_ADVERTISED_PROTOCOL_VERSIONS]);
    expect(c.transports).toEqual([{ type: "streamable-http", endpoint: `${SITE_ORIGIN}/api/exchange/mcp` }]);
    expect([...c.tools].sort()).toEqual([...exchangeAll].sort());
    expect(c.anonymousTools).toEqual(exchangeAnonymous);
    expect([...c.keyGatedTools].sort()).toEqual([...exchangeKeyGated].sort());
    expect(c.toolBehavior.readOnly).toEqual(exchangeAnonymous);
    expect([...c.toolBehavior.mutation].sort()).toEqual([...exchangeKeyGated].sort());
    expect(c.toolCounts).toEqual({ anonymous: exchangeAnonymous.length, authenticated: exchangeAll.length });
    expect(c.authentication.required).toBe(false);
    expect(c.authentication.keyHeaders).toEqual(["x-exchange-agent-key", "x-exchange-proposer-key"]);
    expect(c.authentication.metadataOnlyHeaders).toEqual(["x-exchange-actor-id"]);
    const scopes = Object.fromEntries(c.authentication.scopes.map((s: { name: string; description: string }) => [s.name, s.description]));
    for (const s of ["exchange:attempt", "exchange:propose"]) {
      expect(scopes[s]).toMatch(/valid registered x-exchange-agent-key/);
      expect(scopes[s]).not.toMatch(/agent-key or x-exchange-proposer-key/);
      expect(scopes[s]).not.toMatch(/granted when x-exchange-actor-id/i);
    }
    expect(c.links.agentGuide).toBe(`${SITE_ORIGIN}/agents.md`);
  });

  it("agent-card.json: MCP interface URL and version match the runtime", async () => {
    const c = await json(await agentCard.GET());
    const mcp = c.supportedInterfaces.find((i: { protocolBinding: string }) => i.protocolBinding === "MCP");
    expect(mcp.url).toBe(`${SITE_ORIGIN}/api/mcp`);
    expect(mcp.protocolVersion).toBe(MCP_LATEST_PROTOCOL_VERSION);
  });

  it("agent-card.json: required A2A fields are present and no payment role is claimed", async () => {
    const c = await json(await agentCard.GET());
    expect(c.provider.organization).toBe("SignalAF");
    expect(c.defaultInputModes.length).toBeGreaterThan(0);
    expect(c.defaultOutputModes.length).toBeGreaterThan(0);
    for (const s of c.skills) expect(s.tags.length, s.id).toBeGreaterThan(0);
    expect(JSON.stringify(c)).not.toMatch(/AP2|merchant/i);
  });

  it("agent.json and api-catalog: endpoint is the transport route; tool count is the registry length", async () => {
    const a = await json(await agentJson.GET());
    expect(a.mcp.endpoint).toBe(`${SITE_ORIGIN}/api/mcp`);
    expect(a.mcp.tools).toBe(REMOTE_TOOL_COUNT);
    const cat = await json(await apiCatalog.GET());
    expect(cat.mcp.endpoint).toBe(`${SITE_ORIGIN}/api/mcp`);
    expect(cat.mcp.tools).toBe(REMOTE_TOOL_COUNT);
  });

  it("acp.json: MCP endpoint is the transport route and the count is derived", async () => {
    const raw = await (await acp.GET()).text();
    const c = JSON.parse(raw);
    const svc = c.capabilities.services.find((s: { id: string }) => s.id === "mcp-tools");
    expect(svc.endpoint).toBe(`${SITE_ORIGIN}/api/mcp`);
    expect(svc.description).toContain(`${REMOTE_TOOL_COUNT} MCP tools`);
  });
});

describe("prose surfaces", () => {
  it("agents.md states the served versions, the 8/4 split and the real auth requirement", async () => {
    const md = await (await agentsMd.GET()).text();
    for (const v of MCP_ADVERTISED_PROTOCOL_VERSIONS) expect(md).toContain(v);
    expect(md).toMatch(/8 read-only tools/);
    expect(md).toMatch(/x-exchange-actor-id header is metadata only/);
    expect(md).not.toMatch(/granted when x-exchange-actor-id/i);
    for (const n of exchangeAll) expect(md).toContain(n);
  });

  it("agents.md names every 2026-07-28 request requirement", async () => {
    const md = await (await agentsMd.GET()).text();
    for (const s of ["MCP-Protocol-Version: 2026-07-28", "Mcp-Method", "Mcp-Name", "io.modelcontextprotocol/protocolVersion", "io.modelcontextprotocol/clientCapabilities", "auth_required"]) expect(md).toContain(s);
  });

  it("llms.txt does not claim all 11 Exchange tools to anonymous callers", () => {
    // Source check: the route needs Next's cache + live board data to render.
    const txt = readFile("app/llms.txt/route.ts");
    expect(txt).not.toMatch(/with 11 Exchange tools/);
    expect(txt).toMatch(/8 read-only tools for anonymous callers/);
  });

  it("/mcp page derives the protocol versions from the shared contract (no hard-coded single version)", () => {
    const src = readFile("app/mcp/page.tsx");
    expect(src).toContain("MCP_PROTOCOL_VERSIONS_TEXT");
    expect(src).not.toMatch(/Protocol 2025-06-18/);
  });

  it("no source file reintroduces an actor-id-grants-scope claim", () => {
    for (const f of ["app/agents.md/route.ts", "app/.well-known/exchange-mcp.json/route.ts", "mcp-registry/contribution-exchange.server.json", "app/llms.txt/route.ts"]) {
      expect(readFile(f), f).not.toMatch(/granted when x-exchange-actor-id/i);
    }
  });
});

describe("Ora discovery surfaces", () => {
  it("ARD and server cards refer to the actual public resources and shared protocol versions", async () => {
    const ard = await import("@/app/.well-known/ard.json/route");
    const sig = await import("@/app/api/mcp/server-card/route");
    const exchange = await import("@/app/api/exchange/mcp/server-card/route");
    const wellKnown = await import("@/app/.well-known/mcp/server-card.json/route");
    const documentation = await import("@/app/api/docs/mcp/server-card/route");
    const entries = (await json(ard.GET())).entries;
    expect(entries).toHaveLength(4);
    const productCard = await json(sig.GET());
    expect(await json(wellKnown.GET())).toEqual(productCard);
    expect(productCard.icons).toEqual([
      { src: `${SITE_ORIGIN}/logo.png`, mimeType: "image/png", sizes: ["200x200"] },
    ]);
    expect(entries.map((e: { url: string }) => e.url)).toEqual([
      `${SITE_ORIGIN}/openapi.json`, `${SITE_ORIGIN}/api/mcp/server-card`,
      `${SITE_ORIGIN}/api/docs/mcp/server-card`, `${SITE_ORIGIN}/api/exchange/mcp/server-card`,
    ]);
    for (const [route, path] of [[sig, "/api/mcp"], [exchange, "/api/exchange/mcp"]] as const) {
      const card = await json(route.GET());
      expect(card.remotes[0].url).toBe(SITE_ORIGIN + path);
      expect(card.remotes[0].supportedProtocolVersions).toEqual([...MCP_ADVERTISED_PROTOCOL_VERSIONS]);
      expect(card.description.length).toBeLessThanOrEqual(100);
    }
    const docsCard = await json(documentation.GET());
    expect(docsCard.remotes[0].url).toBe(SITE_ORIGIN + "/api/docs/mcp");
    expect(docsCard.name).not.toBe((await json(sig.GET())).name);
  });

  it("API catalog preserves legacy keys and negotiates a pure Linkset", async () => {
    const legacy = await json(await apiCatalog.GET());
    expect(legacy.mcp).toBeDefined();
    expect(legacy.endpoints).toBeDefined();
    const response = await apiCatalog.GET(new Request(SITE_ORIGIN + "/.well-known/api-catalog", { headers: { Accept: "application/linkset+json" } }));
    expect(response.headers.get("content-type")).toContain("application/linkset+json");
    expect(response.headers.get("vary")).toBe("Accept");
    const negotiated = await json(response);
    expect(Object.keys(negotiated)).toEqual(["linkset"]);
    expect(negotiated.linkset).toEqual(legacy.linkset);
  });
});
