// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
vi.mock("@/lib/board", () => ({ getLeaderboard: () => { throw new Error("Documentation must not read live data"); } }));
import { DOC_RESOURCES, readPublicDocument, searchPublicDocuments } from "@/lib/agent-docs/catalog";
import { POST as ask } from "@/app/ask/route";
import { GET as feed } from "@/app/docs/feed.json/route";
import { GET as jsonLines } from "@/app/docs/feed.jsonl/route";
import { POST as mcp } from "@/app/api/docs/mcp/route";
import { GET as synthetic } from "@/app/api/sandbox/reference/route";

const request = (path: string, value: unknown, headers = {}) => new NextRequest(`https://signalaf.com${path}`, {
  method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(value),
});
async function rpc(method: string, params: unknown = {}) {
  const response = await mcp(request("/api/docs/mcp", { jsonrpc: "2.0", id: 1, method, params }));
  const text = await response.text();
  const payload = text.startsWith("event:") || text.startsWith("data:")
    ? JSON.parse(text.split("\n").find((line) => line.startsWith("data:"))!.slice(5)) : JSON.parse(text);
  return { response, payload };
}
describe("bounded public documentation infrastructure", () => {
  it("reads only the nine static public resources and never consults the live board", async () => {
    expect(DOC_RESOURCES).toHaveLength(9);
    for (const resource of DOC_RESOURCES) expect((await readPublicDocument(resource.uri))?.contents[0].text.length).toBeGreaterThan(20);
    for (const uri of ["file:///etc/passwd", "https://example.com", "sigrank://benchmarks", "../../AGENTS.md"]) expect(await readPublicDocument(uri)).toBeNull();
    expect((await searchPublicDocuments("formula", 999)).length).toBeLessThanOrEqual(7);
    expect((await readPublicDocument("sigrank://docs/contact"))?.contents[0].text).toContain("hello@signalaf.com");
    expect((await readPublicDocument("sigrank://docs/developers"))?.contents[0].text).toContain("https://signalaf.com");
    const contacts = await searchPublicDocuments("contact");
    expect(contacts.find((item) => item.uri === "sigrank://docs/contact")?.url).toBe("https://signalaf.com/contact");
  });
  it("publishes a schema.org feed using exactly that same corpus", async () => {
    const response = await feed();
    const data = await response.json();
    expect(data["@type"]).toBe("DataFeed");
    expect(data.dataFeedElement).toHaveLength(9);
    expect(data.dataFeedElement.every((entry: { item: { text: string } }) => entry.item.text.length > 20)).toBe(true);
    const lines = await jsonLines();
    expect(lines.headers.get("content-type")).toContain("application/x-jsonlines");
    const items = (await lines.text()).trim().split("\n").map((line) => JSON.parse(line));
    expect(items).toHaveLength(9);
    expect(items.every((item) => item["@context"] === "https://schema.org" && item["@type"] === "TechArticle")).toBe(true);
    expect(items).toEqual(data.dataFeedElement.map((entry: { item: unknown }) => entry.item));
  });
  it("negotiates MCP through the installed SDK and exposes read-only tools/resources", async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fixture", version: "1" } });
    expect(init.payload.result.serverInfo.name).toBe("signalaf-documentation");
    const tools = (await rpc("tools/list")).payload.result.tools;
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(["search_documentation", "read_documentation"]);
    expect(tools.every((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint)).toBe(true);
    expect((await rpc("resources/list")).payload.result.resources).toHaveLength(9);
    expect((await rpc("resources/read", { uri: "file:///etc/passwd" })).payload.error).toBeDefined();
    const invalid = (await rpc("tools/call", { name: "read_documentation", arguments: { uri: "sigrank://benchmarks" } })).payload;
    expect(invalid.error || invalid.result?.isError).toBeTruthy();
    const result = (await rpc("tools/call", { name: "search_documentation", arguments: { query: "formula" } })).payload.result;
    expect(JSON.parse(result.content[0].text).results.length).toBeGreaterThan(0);
  });
  it("refuses oversized bodies and hostile browser origins before MCP dispatch", async () => {
    expect((await mcp(request("/api/docs/mcp", { large: "x".repeat(17000) }))).status).toBe(413);
    expect((await mcp(request("/api/docs/mcp", {}, { Origin: "https://evil.example" }))).status).toBe(403);
    expect((await mcp(request("/api/docs/mcp", Array.from({ length: 11 }, () => ({ jsonrpc: "2.0", id: 1, method: "tools/list" }))))).status).toBe(400);
  });
  it("supports current stateless MCP discovery using the protocol envelope", async () => {
    const response = await mcp(request("/api/docs/mcp", {
      jsonrpc: "2.0", id: 2, method: "server/discover", params: { _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
      } },
    }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" }));
    const data = await response.json();
    expect(data.error).toBeUndefined();
    expect(JSON.stringify(data.result)).toContain("signalaf-documentation");
    expect(JSON.stringify(data.result)).toContain("2026-07-28");
  });
  it("offers a fixed synthetic fixture with maintained core computations and no live data", async () => {
    const data = await (await synthetic()).json();
    expect(data.environment).toBe("synthetic");
    expect(data.persisted).toBe(false);
    expect(data.metrics).toMatchObject({ yield: 16, leverage: 8, velocity: 2 });
    expect(data.metrics.log_leverage).toBeCloseTo(Math.log10(8));
  });
  it("returns NLWeb 0.55 list answers and real SSE frames", async () => {
    const query = { query: { text: "formula" }, prefer: { mode: "list" }, meta: { version: "0.55" } };
    const json = await (await ask(request("/ask", query))).json();
    expect(json._meta).toMatchObject({ version: "0.55", response_type: "answer" });
    expect(json.results[0]["@type"]).toBe("TechArticle");
    const response = await ask(request("/ask", { ...query, prefer: { streaming: true } }));
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const frames = (await response.text()).trim().split("\n\n");
    expect(frames[0]).toContain("event: start\n");
    expect(frames[1]).toContain("event: result\n");
    expect(frames.at(-1)).toContain("event: complete\n");
    for (const frame of frames) expect(() => JSON.parse(frame.split("\n")[1].slice(6))).not.toThrow();
  });
  it("reports unsupported generation, invalid queries, unsupported versions and no results honestly", async () => {
    for (const [body, code] of [
      [{ query: { text: "hello" }, prefer: { mode: "summarize" } }, "UNSUPPORTED_MODE"],
      [{ query: { text: "hello" }, meta: { version: "999" } }, "UNSUPPORTED_VERSION"],
      [{ query: { text: "zzzznonexistent" } }, "NO_RESULTS"],
      [{ query: { text: "" } }, "INVALID_QUERY"],
    ] as const) expect((await (await ask(request("/ask", body))).json()).error.code).toBe(code);
    expect((await ask(request("/ask", { data: "x".repeat(9000) }))).status).toBe(413);
  });
});

describe("contact discoverability", () => {
  const queries = ["contact email", "how do I contact the SignalAF team", "contact SignalAF support", "what is the SignalAF email address"];
  it("ranks the contact document first for contact questions", async () => {
    for (const query of queries) {
      const results = await searchPublicDocuments(query);
      expect(results[0]?.uri, query).toBe("sigrank://docs/contact");
      expect(results[0].excerpt).toContain("hello@signalaf.com");
    }
  });
  it("ranks it first through /ask and the docs MCP search_documentation", async () => {
    for (const query of queries) {
      const answer = await (await ask(request("/ask", { query: { text: query } }))).json();
      expect(answer.results[0]["@id"], query).toBe("sigrank://docs/contact");
      expect(answer.results[0].url).toBe("https://signalaf.com/contact");
      const result = (await rpc("tools/call", { name: "search_documentation", arguments: { query } })).payload.result;
      expect(JSON.parse(result.content[0].text).results[0].uri, query).toBe("sigrank://docs/contact");
    }
  });
  it("still finds other documents by their own words", async () => {
    expect((await searchPublicDocuments("formula"))[0]).toBeDefined();
    expect((await searchPublicDocuments("developer guide API MCP setup"))[0].uri).toBe("sigrank://docs/developers");
  });
  it("supports a signalaf.com URL filter and reports unsupported filters clearly", async () => {
    const scoped = await (await ask(request("/ask", { query: { text: "email", site: "https://signalaf.com/contact" } }))).json();
    expect(scoped.results.map((item: { "@id": string }) => item["@id"])).toEqual(["sigrank://docs/contact"]);
    const wrong = await (await ask(request("/ask", { query: { text: "email", site: "https://example.com" } }))).json();
    expect(wrong.error.code).toBe("UNSUPPORTED_FILTER");
    expect(wrong.error.message).toContain("signalaf.com");
  });
  it("keeps prefix and plural matches and requires a path boundary for site filters", async () => {
    const hit = async (query: string) => (await searchPublicDocuments(query, 7)).map((item) => item.uri);
    expect((await hit("leader")).length).toBeGreaterThan(0);
    expect((await hit("token")).length).toBeGreaterThan(0);
    expect(await hit("classes")).toEqual(await hit("class"));
    expect((await hit("classes")).length).toBeGreaterThan(0);
    expect((await hit("status")).length).toBeGreaterThan(0);
    expect((await searchPublicDocuments("email", 5, { pathPrefix: "/contact" })).map((item) => item.uri)).toEqual(["sigrank://docs/contact"]);
    expect(await searchPublicDocuments("email", 5, { pathPrefix: "/cont" })).toEqual([]);
  });
});
