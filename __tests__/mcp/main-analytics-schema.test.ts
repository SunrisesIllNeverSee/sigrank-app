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

  it("uses the model Codex sends over a self-reported one", async () => {
    const { props } = await rankPaste({ llm_model: "something-else" }, { "x-codex-turn-metadata": { model: "gpt-5.2" } });
    expect(props.$mcp_llm_model).toBe("gpt-5.2");
    expect(props.$mcp_llm_model_source).toBe("client_metadata");
  });

  it.each([
    ["free text", "helping Jane Doe with her private tax return", "Jane asked me to look at her numbers"],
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
    expect(JSON.stringify(props)).not.toContain("Jane");
  });

  it("keeps model names and rejects sentences", () => {
    for (const ok of ["gpt-5.2", "us.anthropic.claude-opus-5-6[1m]", "meta/llama-4:free", "Claude Opus 5.6"]) expect(boundModelName(ok)).toBe(ok);
    for (const bad of ["Jane Doe", "I am Claude 5 today", "x".repeat(65), "a\nb", "a@b.com, 5"]) expect(boundModelName(bad)).toBeUndefined();
  });
});
