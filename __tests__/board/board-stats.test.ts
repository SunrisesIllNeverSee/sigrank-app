/** The public stats and the llms files describe the same rows the board reads. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { computeCascadeMetrics } from "@/lib/analytics/cascade";
import type { LeaderboardRow } from "@/lib/board";

const state = vi.hoisted(() => ({ rows: [] as unknown[], params: [] as unknown[] }));
vi.mock("@/lib/board", () => ({
  getLeaderboard: async (params: unknown) => {
    state.params.push(params);
    return state.rows;
  },
  getHomepageStats: async () => ({ total_operators: 5, top_yield: 9, isPlaceholder: false }),
}));

const { boardStats, TRACKED_BOARD } = await import("@/lib/stats/board-stats");
const { getAverageUsersColumn } = await import("@/lib/marketing/top-operator-column");
const { GET } = await import("@/app/api/v1/stats/route");

function row(codename: string, pillars: [number, number, number, number], domain: string | null, tier = "BASE I") {
  const [input, output, cacheCreate, cacheRead] = pillars;
  return {
    operator: { codename, primary_domain: domain, isPlaceholder: false },
    snapshot: { class_tier: tier, cascade: computeCascadeMetrics({ input, output, cacheCreate, cacheRead }) },
    telemetry: { fresh_input: input, output, cache_create: cacheCreate, cache_read: cacheRead },
  } as unknown as LeaderboardRow;
}

const M = 1_000_000;
const rows = [
  row("a", [10 * M, 10 * M, 5 * M, 20 * M], "claude"), // Yield 2
  row("b", [10 * M, 10 * M, 5 * M, 40 * M], "claude", "POWER I"), // Yield 4
  row("no-cache-write", [10 * M, 10 * M, 0, 90 * M], "chatgpt"), // Yield 9
  row("input-dump", [900 * M, 1 * M, 1 * M, 1 * M], null), // outlier
];

beforeEach(() => {
  state.rows = rows;
  state.params = [];
});

describe("boardStats", () => {
  it("sums and counts every row, one per operator", () => {
    const s = boardStats(rows)!;
    expect(s.total_input_tokens).toBe(930 * M);
    expect(s.total_tokens).toBe(930 * M + 31 * M + 11 * M + 151 * M);
    expect(s.yieldable_operator_count).toBe(4);
    expect(s.max_yield).toBe(9);
    expect(s.platforms).toEqual({ claude: 2, chatgpt: 1 });
    expect(s.class_tiers).toEqual({ "BASE I": 3, "POWER I": 1 });
  });

  it("is null without rows, so an outage is not a zero", () => {
    expect(boardStats([])).toBeNull();
  });

  it("gives the median /sigrank shows, from the same read", async () => {
    const s = boardStats(rows)!;
    const column = (await getAverageUsersColumn())!;
    expect(s.median_yield!.toFixed(2)).toBe(column.yield_);
    expect(s.median_yield_operator_count).toBe(2);
    expect(JSON.stringify(state.params[0])).toBe(JSON.stringify(TRACKED_BOARD));
  });
});

describe("GET /api/v1/stats", () => {
  const get = async () => (await GET(new NextRequest("https://signalaf.com/api/v1/stats"))).json();

  it("serves the board aggregates under the existing names", async () => {
    const body = await get();
    expect(body).toMatchObject({ total_operators: 5, top_yield: 9, median_yield: 3, max_yield: 9, platform_count: 2 });
  });

  it("leaves the aggregates out while the board has no rows", async () => {
    state.rows = [];
    const body = await get();
    expect(body.median_yield).toBe(0);
    expect(body).not.toHaveProperty("total_tokens");
  });
});
