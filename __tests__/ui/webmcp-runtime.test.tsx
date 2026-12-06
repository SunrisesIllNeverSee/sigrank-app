import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Ajv from "ajv";
import { WebMcpRegistrar } from "@/components/webmcp/register-tools";

const route = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname }));
type Tool = Parameters<NonNullable<Document["modelContext"]>["registerTool"]>[0];
let registered: Map<string, Tool>;
let fetchMock: ReturnType<typeof vi.fn>;
let beacon: ReturnType<typeof vi.fn>;

beforeEach(() => {
  route.pathname = "/";
  registered = new Map();
  Object.defineProperty(document, "modelContext", { configurable: true, value: {
    registerTool: vi.fn((tool: Tool, options?: { signal?: AbortSignal }) => {
      if (registered.has(tool.name)) throw new Error("duplicate registration");
      registered.set(tool.name, tool);
      options?.signal?.addEventListener("abort", () => registered.delete(tool.name), { once: true });
      return Promise.resolve();
    }),
  } });
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ entries: [] }), text: async () => "methodology" }));
  vi.stubGlobal("fetch", fetchMock);
  beacon = vi.fn(() => true);
  Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: beacon });
});
afterEach(() => {
  cleanup();
  delete document.modelContext;
  vi.unstubAllGlobals();
});

describe("WebMCP runtime", () => {
  it("keeps compatible names, read hints and page scopes across SPA navigation and remounts", () => {
    const page = render(<WebMcpRegistrar />);
    expect([...registered.keys()]).toEqual(["search_operators", "get_operator", "get_leaderboard", "get_operator_history", "get_metric_leaders", "compare_operators", "get_operator_report", "export_leaderboard_csv", "get_methodology"]);
    route.pathname = "/exchange/signals";
    page.rerender(<WebMcpRegistrar />);
    expect(registered.size).toBe(13);
    for (const tool of registered.values()) expect(tool.annotations?.readOnlyHint).toBe(true);
    expect([...registered.values()].filter(tool => tool.annotations?.untrustedContentHint).map(tool => tool.name)).toEqual([
      "search_operators", "get_operator", "get_leaderboard", "get_metric_leaders",
      "compare_operators", "get_operator_report", "export_leaderboard_csv", "exchange_list_signals", "exchange_get_signal",
    ]);
    expect([...registered.keys()].some(name => /propose|create_attempt|submit_attempt/.test(name))).toBe(false);
    route.pathname = "/developers";
    page.rerender(<WebMcpRegistrar />);
    expect(registered.size).toBe(9);
    page.unmount();
    expect(registered.size).toBe(0);
    render(<WebMcpRegistrar />);
    expect(registered.size).toBe(9);
  });

  it("publishes valid object schemas with documented parameters", () => {
    route.pathname = "/exchange";
    render(<WebMcpRegistrar />);
    const ajv = new Ajv({ strict: false });
    for (const tool of registered.values()) {
      expect(ajv.validateSchema(tool.inputSchema)).toBe(true);
      expect(tool.inputSchema.type).toBe("object");
      for (const parameter of Object.values(tool.inputSchema.properties ?? {})) {
        expect((parameter as { description?: string }).description?.length).toBeGreaterThan(0);
      }
    }
  });

  it("reads dashboard history and metric leaders without a mutation request or input telemetry", async () => {
    render(<WebMcpRegistrar />);
    await act(async () => {
      await registered.get("get_operator_history")!.execute({ codename: "a/b", window: "7d", limit: 4 });
      await registered.get("get_metric_leaders")!.execute({ metric: "velocity", limit: 3 });
    });
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      "http://localhost:3000/api/v1/operators/a%2Fb/history?window=7d&limit=4",
      "http://localhost:3000/api/v1/metrics/leaders?metric=velocity&window=30d&limit=3",
    ]);
    const payload = JSON.parse(await beacon.mock.calls[0][1].text());
    expect(Object.keys(payload).sort()).toEqual(["duration_ms", "result", "tool_name", "transport"]);
    expect(payload.result).toBe("success");
  });

  it("compares public records and reads only public reports without cookies or a counter write", async () => {
    render(<WebMcpRegistrar />);
    const comparison = await registered.get("compare_operators")!.execute({ codename_a: "first", codename_b: "second" });
    expect(comparison).toHaveProperty("operator_a");
    expect(comparison).toHaveProperty("operator_b");
    await registered.get("get_operator_report")!.execute({ codename: "first" });
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      "http://localhost:3000/api/v1/operators/first",
      "http://localhost:3000/api/v1/operators/second",
      "http://localhost:3000/api/v1/operators/first/report",
    ]);
    for (const call of fetchMock.mock.calls) expect(call[1]).toEqual({ credentials: "omit" });
  });

  it("returns bounded public CSV text without a download, input leak or extra request", async () => {
    render(<WebMcpRegistrar />);
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ entries: [
      { rank: 1, display_name: " =HYPERLINK(\"bad\")", codename: "first", platform: "codex", yield_: 2 },
      { rank: 2, display_name: "x".repeat(1000), codename: "second" },
      { rank: 3, codename: "excluded" },
    ] }) });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
    const out = await registered.get("export_leaderboard_csv")!.execute({ window: "7d", limit: 2 }) as { csv: string; row_count: number };
    expect(out.row_count).toBe(2);
    expect(out.csv).toContain("' =HYPERLINK");
    expect(out.csv).toContain("x".repeat(512));
    expect(out.csv).not.toContain("x".repeat(513));
    expect(out.csv).not.toContain("excluded");
    expect(click).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("http://localhost:3000/api/v1/leaderboard?window=7d&limit=2", { credentials: "omit" });
    const payload = JSON.parse(await beacon.mock.calls[0][1].text());
    expect(payload).not.toHaveProperty("csv");
    expect(payload).not.toHaveProperty("input");
    click.mockRestore();
  });

  it("exports an empty public result as a header and rejects unsupported windows", async () => {
    render(<WebMcpRegistrar />);
    const out = await registered.get("export_leaderboard_csv")!.execute({}) as { csv: string; row_count: number; requested_limit: number };
    expect(out.row_count).toBe(0);
    expect(out.requested_limit).toBe(25);
    expect(out.csv).toBe("rank,display_name,codename,class_tier,platform,yield_,leverage,velocity,total_tokens,last_seen\n");
    fetchMock.mockClear();
    await expect(registered.get("export_leaderboard_csv")!.execute({ window: "private" })).rejects.toThrow("window");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([0, -1, 101, 1.5, "100", Infinity])("rejects invalid CSV limits before fetching: %s", async limit => {
    render(<WebMcpRegistrar />);
    await expect(registered.get("export_leaderboard_csv")!.execute({ limit })).rejects.toThrow("limit");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects HTTP errors and records error rather than successful execution", async () => {
    render(<WebMcpRegistrar />);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429 });
    await expect(registered.get("get_leaderboard")!.execute({})).rejects.toThrow("429");
    const payload = JSON.parse(await beacon.mock.calls[0][1].text());
    expect(payload.result).toBe("error");
  });

  it("falls back to keepalive fetch when sendBeacon declines delivery", async () => {
    render(<WebMcpRegistrar />);
    beacon.mockReturnValue(false);
    await registered.get("get_methodology")!.execute({});
    expect(fetchMock.mock.calls[1][0]).toBe("/api/exchange/observability/beacon");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "POST", keepalive: true });
  });

  it("renders normally without WebMCP", () => {
    delete document.modelContext;
    expect(() => render(<WebMcpRegistrar />)).not.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
