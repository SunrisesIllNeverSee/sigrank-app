// @vitest-environment node
/**
 * /api/mcp and JSON-RPC batches (legacy 2025-03-26 clients): the batch goes to
 * the SDK (at most 10 messages), an accepted batch that lists tools is recorded
 * once after the SDK answers, and an Exchange tool inside a batch never reaches
 * the Exchange dispatcher.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  recordMcpCall: vi.fn(async (_r: Record<string, unknown>) => {}),
  dispatchExchangeTool: vi.fn(async () => ({ content: [] })),
}));

vi.mock("@/lib/infra/distributed-rate-limit", () => ({
  checkDistributedRateLimit: async (_d: string[], c: { max: number }) => ({ ok: true, retryAfter: 0, limit: c.max, remaining: c.max, reset: 60 }),
}));
vi.mock("@/lib/exchange/mcp-observability", async (orig) => ({
  ...(await orig<typeof import("@/lib/exchange/mcp-observability")>()),
  recordMcpCall: h.recordMcpCall,
}));
vi.mock("@/lib/exchange/mcp-server", async (orig) => ({
  ...(await orig<typeof import("@/lib/exchange/mcp-server")>()),
  dispatchExchangeTool: h.dispatchExchangeTool,
}));

import { POST } from "@/app/api/mcp/route";

const V = "2025-03-26";
const send = (body: unknown, extra: Record<string, string> = {}) =>
  POST(new NextRequest("https://signalaf.com/api/mcp", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...extra },
  }));
const INIT = { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: V, capabilities: {}, clientInfo: { name: "batch-client", version: "1" } } };
/** Legacy handshake (initialize on its own, as the spec requires), then the batch on the same session. */
async function post(batch: unknown[]) {
  const init = await send(INIT);
  const session = init.headers.get("mcp-session-id");
  await init.text();
  h.recordMcpCall.mockClear();
  return send(batch, { "mcp-protocol-version": V, ...(session ? { "mcp-session-id": session } : {}) });
}

/** The batch reply as an array of JSON-RPC messages, whether sent as JSON or as SSE frames. */
async function replies(res: Response): Promise<Array<{ id: unknown; result?: unknown; error?: { code: number } }>> {
  const text = await res.text();
  if (res.headers.get("content-type")?.includes("text/event-stream")) {
    return text.split("\n").filter((l) => l.startsWith("data:")).flatMap((l) => {
      const v = JSON.parse(l.slice(5));
      return Array.isArray(v) ? v : [v];
    });
  }
  const v = JSON.parse(text);
  return Array.isArray(v) ? v : [v];
}

beforeEach(() => {
  h.recordMcpCall.mockClear();
  h.dispatchExchangeTool.mockClear();
});

describe("/api/mcp JSON-RPC batch", () => {
  it("answers each message of a legacy batch instead of rejecting the array", async () => {
    const res = await post([
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 2, method: "ping" },
    ]);
    expect(res.status).toBe(200);
    const out = await replies(res);
    expect(out.map((m) => m.id).sort()).toEqual([1, 2]);
    expect(out.every((m) => m.error === undefined)).toBe(true);
  });

  it("records one tools_list row per accepted batch, with the item count", async () => {
    const res = await post([
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 2, method: "ping" },
      { jsonrpc: "2.0", id: 3, method: "tools/list" },
    ]);
    expect(res.status).toBe(200);
    const ops = h.recordMcpCall.mock.calls.map(([r]) => r);
    expect(ops.map((r) => r.operation)).toEqual(["tools_list"]);
    expect(ops[0].result).toBe("success");
    expect(ops[0].metadata).toEqual({ batch: true, items: 2 });
  });

  it("a batch the SDK refuses is not recorded as a success", async () => {
    // initialize inside a batch makes the SDK refuse the whole batch.
    const res = await send([INIT, { jsonrpc: "2.0", id: 1, method: "tools/list" }]);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(h.recordMcpCall.mock.calls.filter(([r]) => r.operation === "tools_list")).toEqual([]);
  });

  it("refuses a batch longer than 10 messages before the SDK sees it", async () => {
    const big = Array.from({ length: 11 }, (_, i) => ({ jsonrpc: "2.0", id: i + 1, method: "tools/list" }));
    const res = await post(big);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe(-32600);
    // Only the rejection row is written; no tools_list call is counted.
    expect(h.recordMcpCall.mock.calls.filter(([r]) => r.operation === "tools_list")).toEqual([]);
  });

  it("initialize inside a batch is refused by the SDK and not recorded as a success", async () => {
    const res = await send([INIT, { jsonrpc: "2.0", id: 2, method: "ping" }]);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(h.recordMcpCall.mock.calls.filter(([r]) => r.operation === "initialize")).toEqual([]);
  });

  it("an Exchange tool inside a batch is not dispatched through the bridge", async () => {
    const res = await post([
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "exchange_propose", arguments: {} } },
    ]);
    expect(h.dispatchExchangeTool).not.toHaveBeenCalled();
    const call = (await replies(res)).find((m) => m.id === 2);
    expect(call).toBeDefined();
    // Unknown to the SigRank server: either a JSON-RPC error or an isError tool result, never a success.
    const failed = call!.error !== undefined || (call!.result as { isError?: boolean } | undefined)?.isError === true;
    expect(failed).toBe(true);
  });

  it("rejects a modern stateless batch without recording discovery success", async () => {
    const modern = "2026-07-28";
    const meta = {
      "io.modelcontextprotocol/protocolVersion": modern,
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const res = await send([
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta } },
      { jsonrpc: "2.0", id: 2, method: "ping", params: { _meta: meta } },
    ], { "mcp-protocol-version": modern });
    expect(res.status).toBe(400);
    const out = await replies(res);
    expect(out.some((m) => m.error !== undefined)).toBe(true);
    expect(h.recordMcpCall.mock.calls.filter(([r]) => r.operation === "tools_list" && r.result === "success")).toEqual([]);
  });

  it("a single message still goes through the existing checks", async () => {
    const res = await send({ jsonrpc: "1.0", id: 1, method: "ping" });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe(-32600);
  });
});
