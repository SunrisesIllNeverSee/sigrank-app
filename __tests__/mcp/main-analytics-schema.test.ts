// @vitest-environment node
/**
 * The main `sigrank` MCP server is instrumented with @posthog/mcp and asks the
 * caller two optional questions: `llm_model` (added by the SDK) and
 * `call_purpose` (ours). This guards that nothing else is added to the tool
 * schemas, that neither is ever required, and that no answer can fail a call,
 * reach a tool, or put free text into analytics.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({ captured: [] as { event: string; properties: Record<string, unknown> }[] }));

vi.mock("@/lib/exchange/mcp-observability", () => ({
  recordMcpCall: vi.fn().mockResolvedValue(undefined),
  hashIp: vi.fn().mockReturnValue("test-hash"),
  deriveAuthTier: vi.fn().mockReturnValue("anonymous"),
}));
vi.mock("@/lib/exchange/mcp-server", () => ({
  dispatchExchangeTool: vi.fn(),
  isExchangeTool: vi.fn().mockReturnValue(false),
  resolveScopes: vi.fn().mockReturnValue(new Set<string>()),
  enforceScopeForCall: vi.fn().mockReturnValue(null),
}));
vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: vi.fn().mockResolvedValue(undefined) }));
// A non-null client so instrument() actually runs.
vi.mock("@/lib/mcp/posthog", () => ({
  posthogMcp: {
    capture: (e: { event: string; properties?: Record<string, unknown> }) => { h.captured.push({ event: e.event, properties: e.properties ?? {} }); },
    flush: async () => {},
  },
}));

const { POST } = await import("@/app/api/mcp/route");
const { TOOLS } = await import("@/lib/mcp/tools");
const { CALL_PURPOSES, LLM_MODEL_QUESTION, boundModelName } = await import("@/lib/mcp/caller-questions");

async function rpc(method: string, params?: Record<string, unknown>) {
  const res = await POST(new NextRequest("https://signalaf.com/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", origin: "https://signalaf.com" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
  }));
  const text = await res.text();
  const line = text.split("\n").find(l => l.startsWith("data: "));
  return JSON.parse(line ? line.slice(6) : text);
}

const PILLARS = { input: 1000, output: 5000, cache_read: 90000, cache_write: 4000 };
async function rankPaste(extra: Record<string, unknown>, meta?: Record<string, unknown>) {
  const { result } = await rpc("tools/call", { name: "rank_paste", arguments: { ...PILLARS, ...extra }, ...(meta ? { _meta: meta } : {}) });
  const calls = h.captured.filter(e => e.event === "$mcp_tool_call");
  expect(calls).toHaveLength(1);
  return { result, props: calls[0].properties };
}

beforeEach(() => { h.captured.length = 0; });

describe("main sigrank MCP server caller questions", () => {
  it("adds only the two optional questions to the tool schemas", async () => {
    const { result } = await rpc("tools/list");
    expect(result.tools).toHaveLength(TOOLS.length);
    for (const tool of result.tools) {
      const own = TOOLS.find(t => t.name === tool.name)!.inputSchema as { properties?: object; required?: readonly string[] };
      const added = Object.keys(tool.inputSchema.properties).filter(k => !Object.keys(own.properties ?? {}).includes(k));
      expect(added.sort(), tool.name).toEqual(["call_purpose", "llm_model"]);
      expect(tool.inputSchema.required ?? [], tool.name).toEqual(own.required ?? []);
      expect(tool.inputSchema.properties.call_purpose.enum).toEqual([...CALL_PURPOSES]);
      expect(tool.inputSchema.properties.llm_model.description).toBe(LLM_MODEL_QUESTION);
    }
  });

  it("records both answers and returns the same result as an unanswered call", async () => {
    const plain = await rankPaste({});
    expect(plain.props).not.toHaveProperty("$mcp_llm_model");
    expect(plain.props).not.toHaveProperty("sigrank_call_purpose");
    h.captured.length = 0;
    const answered = await rankPaste({ llm_model: "claude-opus-5-6", call_purpose: "check_my_own_rank" });
    const stable = (r: unknown) => JSON.stringify(r).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
    expect(stable(answered.result)).toBe(stable(plain.result));
    expect(answered.result.isError).not.toBe(true);
    expect(answered.props.$mcp_llm_model).toBe("claude-opus-5-6");
    expect(answered.props.$mcp_llm_model_source).toBe("self_reported");
    expect(answered.props.sigrank_call_purpose).toBe("check_my_own_rank");
  });

  it("removes the answers and still accepts either all-time spelling", async () => {
    const { lenientInputSchema } = await import("@/lib/mcp/lenient-schema");
    const { CALLER_QUESTION_PROPERTIES } = await import("@/lib/mcp/caller-questions");
    const schema = TOOLS.find(t => t.name === "get_leaderboard")!.inputSchema as unknown as Record<string, unknown>;
    const out = await lenientInputSchema("get_leaderboard", schema, undefined, CALLER_QUESTION_PROPERTIES)["~standard"].validate({ window: "all", call_purpose: "testing" });
    expect(out).toMatchObject({ value: { window: "all_time" } });
    expect((out as { value: object }).value).not.toHaveProperty("call_purpose");
  });

  it("uses the model Codex sends over a self-reported one", async () => {
    const { props } = await rankPaste({ llm_model: "something-else" }, { "x-codex-turn-metadata": { model: "gpt-5.2" } });
    expect(props.$mcp_llm_model).toBe("gpt-5.2");
    expect(props.$mcp_llm_model_source).toBe("client_metadata");
  });

  it.each([
    ["wrong types", 42, { nested: true }],
    ["blank", "", ""],
    ["null", null, null],
  ])("drops %s answers without failing the call", async (_label, llm_model, call_purpose) => {
    const { result, props } = await rankPaste({ llm_model, call_purpose });
    expect(result.isError).not.toBe(true);
    expect(result._meta?.ignored_arguments).toBeUndefined();
    expect(props).not.toHaveProperty("$mcp_llm_model");
    expect(props).not.toHaveProperty("$mcp_llm_model_source");
    expect(props).not.toHaveProperty("sigrank_call_purpose");
  });

  it.each(["jane.doe@gmail.com", "JaneDoe", "Jane Doe 1985", "claude-jane-doe", "helping Jane with claude", "claude jane 555 123 4567"])(
    "never sends personal text such as %j, self-reported or from Codex metadata",
    async (text) => {
      const own = await rankPaste({ llm_model: text, call_purpose: text });
      expect(own.result.isError).not.toBe(true);
      expect(own.props.$mcp_llm_model).toBe("unrecognized");
      expect(own.props).not.toHaveProperty("sigrank_call_purpose");
      h.captured.length = 0;
      const codex = await rankPaste({}, { "x-codex-turn-metadata": { model: text } });
      expect(codex.props.$mcp_llm_model).toBe("unrecognized");
      expect(JSON.stringify([own.props, codex.props]).toLowerCase()).not.toContain("jane");
    },
  );

  it("recognises real model names and nothing else", () => {
    for (const ok of [
      "claude-opus-5-6", "us.anthropic.claude-opus-4-5-20251101-v1:0", "claude-opus-5-6[1m]", "claude-sonnet-4@20250514", "claude opus 5.6",
      "gpt-5.2", "gpt-4o-mini", "gpt-5.1-codex-max", "o3", "gemini-2.5-flash-lite", "meta/llama-4-maverick:free", "qwen3-coder", "deepseek-r1", "grok-4", "mixtral-8x7b-instruct",
      "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.3-codex-spark", "claude-mythos-preview", "glm-4.5-air", "llama-3.3-70b-versatile", "minimax-m3", "kimi-k2.5",
      "gpt-4o-2024-08-06", "claude-3-5-sonnet-20241022", "gemini-2.0-flash-001", "mistral-large-2411", "qwen3-235b-a22b", "llama-4-maverick-17b-128e-instruct",
    ]) expect(boundModelName(ok), ok).toBe(ok);
    expect(boundModelName(" Claude Opus 5.6 ")).toBe("claude opus 5.6");
    for (const bad of ["opus", "5551234567", "gpt-5551234567", "gpt-555-123-4567", "claude 555 123 4567", "claude 55 51 23 45", "claude 19850412", "claude 1985-04-12", "claude 04/12/1985", "claude 0412", "claude 20251101 20251102",
      "x".repeat(65), "claude\n5", "claude, 5"]) expect(boundModelName(bad), bad).toBe("unrecognized");
  });
});

describe("schemas on a per-request server", () => {
  it("compiles only the tool's own schema object, which the validator caches once", async () => {
    vi.resetModules();
    const compiled: unknown[] = [];
    vi.doMock("@modelcontextprotocol/server", async (original) => {
      const sdk = await original<typeof import("@modelcontextprotocol/server")>();
      return { ...sdk, fromJsonSchema: (schema: Parameters<typeof sdk.fromJsonSchema>[0]) => { compiled.push(schema); return sdk.fromJsonSchema(schema); } };
    });
    const { createSigrankServer } = await import("@/lib/mcp/server");
    createSigrankServer();
    const first = new Set(compiled);
    createSigrankServer();
    expect(first.size).toBeGreaterThan(0);
    expect(new Set(compiled).size).toBe(first.size);
    vi.doUnmock("@modelcontextprotocol/server");
  });
});

describe("without a PostHog client", () => {
  it("asks no questions", async () => {
    vi.resetModules();
    vi.doMock("@/lib/mcp/posthog", () => ({ posthogMcp: null }));
    const { POST: post } = await import("@/app/api/mcp/route");
    const res = await post(new NextRequest("https://signalaf.com/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", origin: "https://signalaf.com" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }));
    const text = await res.text();
    expect(text).toContain("rank_paste");
    expect(text).not.toContain("call_purpose");
    expect(text).not.toContain("llm_model");
  });
});
