// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

const h = vi.hoisted(() => ({ getLeaderboard: vi.fn(), outcome: "not_found", error: undefined as string | undefined }));
vi.mock("@/lib/board", () => ({ getLeaderboard: h.getLeaderboard, getOperator: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/exchange/mcp-tools", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  handleDiscoverDomain: vi.fn(async () => ({ outcome: h.outcome, domain: "example.com", error: h.error })),
  handleGetPolicy: vi.fn(async () => ({ outcome: h.outcome, domain: "example.com" })),
  handlePreflight: vi.fn(async () => ({ outcome: h.outcome, domain: "example.com" })),
}));

const { callTool, TOOLS, EXAMPLE_ARGUMENTS } = await import("@/lib/mcp/tools");
const { lenientInputSchema, validationHelp } = await import("@/lib/mcp/lenient-schema");
const { dispatchExchangeTool } = await import("@/lib/exchange/mcp-server");

const schemaOf = (name: string) => TOOLS.find((t) => t.name === name)!.inputSchema as unknown as Record<string, unknown>;
const validate = async (name: string, value: unknown) =>
  (await lenientInputSchema(name, schemaOf(name))["~standard"].validate(value)) as { value?: Record<string, unknown>; issues?: unknown[] };
const parse = (out: unknown) => JSON.parse((out as { content: { text: string }[] }).content[0].text);
const board = (n: number) => Array.from({ length: n }, (_, i) => ({
  global_rank: i + 1, operator: { codename: `op-${i}`, display_name: `Op ${i}` }, snapshot: { class_tier: "BASE I", cascade: null },
}));

beforeEach(() => { h.getLeaderboard.mockReset().mockResolvedValue(board(40)); h.outcome = "not_found"; h.error = undefined; });

describe("board defaults and counts", () => {
  it.each(["get_leaderboard", "field_anomaly"])("%s reads the all-time board unless told otherwise", async (name) => {
    await callTool(name, {}, {} as NextRequest);
    expect(h.getLeaderboard).toHaveBeenCalledWith(expect.objectContaining({ window: "all_time" }));
    expect((schemaOf(name).properties as Record<string, { default?: string }>).window.default).toBe("all_time");
  });

  it("reports the board size only when the whole board was returned", async () => {
    h.getLeaderboard.mockImplementation(async (p: { limit: number }) => board(40).slice(0, p.limit));
    const page = parse(await callTool("get_leaderboard", { limit: 5, window: "30d" }, {} as NextRequest));
    expect(page).toMatchObject({ window: "30d", returned_count: 5, has_more: true });
    expect(page).not.toHaveProperty("total_operators");
    expect(page.entries.map((e: { rank: number }) => e.rank)).toEqual([1, 2, 3, 4, 5]);
    for (const limit of [40, 41]) {
      expect(parse(await callTool("get_leaderboard", { limit }, {} as NextRequest))).toMatchObject({ total_operators: 40, returned_count: 40, has_more: false });
    }
  });

  it("a thin window points to the all-time board; the all-time board does not point to itself", async () => {
    h.getLeaderboard.mockResolvedValue(board(3));
    expect(parse(await callTool("field_anomaly", { window: "7d" }, {} as NextRequest)).message).toContain('window "all_time"');
    vi.useFakeTimers({ now: Date.now() + 120_000 }); // past the 60s board memo
    try {
      expect(parse(await callTool("field_anomaly", {}, {} as NextRequest)).message).not.toContain("Retry with");
    } finally { vi.useRealTimers(); }
  });
});

describe("all-time spelling", () => {
  const pillars = { input: 1, output: 1, cache_read: 1, cache_write: 1 };

  it.each(TOOLS.filter((t) => "window" in (t.inputSchema.properties as object)).map((t) => t.name))("%s accepts window all", async (name) => {
    const required = Object.fromEntries(((schemaOf(name).required ?? []) as string[]).map((k) => [k, 50]));
    const out = await validate(name, { ...required, window: "all" });
    expect(out.issues).toBeUndefined();
    expect(out.value?.window).toBe("all_time");
  });

  it("rank_windows accepts all_time and keeps an explicit all", async () => {
    expect((await validate("rank_windows", { all_time: pillars })).value).toEqual({ all: pillars });
    expect((await validate("rank_windows", { all: pillars })).value).toEqual({ all: pillars });
  });

  it("still rejects an unknown window", async () => {
    expect((await validate("get_leaderboard", { window: "1y" })).issues?.length).toBeGreaterThan(0);
  });
});

describe("dead ends", () => {
  it("get_operator's example call uses a real codename, not a placeholder", () => {
    const help = validationHelp("get_operator", schemaOf("get_operator"), EXAMPLE_ARGUMENTS.get_operator);
    expect(help).toContain("Required fields: codename.");
    expect(help).toMatch(/get_operator \{"codename":"signal-[0-9a-f]{10}"\}/);
  });

  it.each(["exchange_discover_domain", "exchange_get_policy", "exchange_preflight"])("%s says where to find a working domain", async (name) => {
    const run = async () => parse(await dispatchExchangeTool(name, { domain: "example.com", category: "research" }, {} as NextRequest));
    const missing = await run();
    expect(missing.outcome).toBe("not_found");
    expect(missing.next_step).toContain("exchange_list_signals");
    h.outcome = "self_hosted";
    expect(await run()).not.toHaveProperty("next_step");
  });

  it.each([
    ["manifest is not valid JSON", true],
    ["prohibited host (resolves to private/loopback/metadata address)", false],
  ])("an invalid domain (%s) gets a next step: %s", async (error, hinted) => {
    h.outcome = "invalid"; h.error = error;
    const out = parse(await dispatchExchangeTool("exchange_discover_domain", { domain: "example.com" }, {} as NextRequest));
    expect("next_step" in out).toBe(hinted);
  });
});
