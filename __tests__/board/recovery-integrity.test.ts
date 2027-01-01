/**
 * __tests__/board/recovery-integrity.test.ts
 *
 * Regression coverage for the 2026-12-01 SEO recovery (schema, hydration, labelled counts):
 *
 *   SCH-01  board ItemList: no ListItem carries both `url` and `item`.
 *   SCH-02  the live board's Dataset describes the live board, never the
 *           July 2026 study cohort; the study Dataset stays on /research.
 *   SCH-03d one spelling of the GitHub account in structured data.
 *   SCH-09  Organization / WebSite JSON-LD has one emitter (the root layout).
 *   AEO-05  every published operator count comes from one module and carries
 *           its population label; llms-full.txt prints the board's own #1.
 *
 * Fixture cascades come from the real computeCascadeMetrics. Nothing here
 * asserts a score or a rank order beyond "same rows in, same #1 out".
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeCascadeMetrics } from "@/lib/analytics/cascade";
import type { LeaderboardRow } from "@/lib/board/types";

const g = globalThis as Record<string, unknown>;

vi.mock("@/lib/board/cached", () => ({
  getLeaderboard: async (params: unknown) => {
    ((g.__calls as unknown[]) ??= []).push(params);
    return g.__rows as LeaderboardRow[];
  },
  getHallOfSignal: async () => [],
}));

vi.mock("@/lib/board", () => ({
  getLeaderboardResult: async (params: unknown) => {
    ((g.__resultCalls as unknown[]) ??= []).push(params);
    return { rows: g.__unavailable ? [] : (g.__rows as LeaderboardRow[]), unavailable: !!g.__unavailable };
  },
  getLeaderboard: async () => (g.__unavailable ? [] : (g.__rows as LeaderboardRow[])),
  getHomepageStats: async () => ({
    total_operators: 1662,
    total_snapshots: 2413,
    total_tokens_scored: 9_000_000_000,
    transmitter_count: 7,
    top_operator_codename: "Seed Record Leader",
    top_signa_rate: 0,
    top_yield: 44_632_698.78,
    active_last_hour: 0,
    comparisons_ran: 0,
  }),
}));

const jsonld = await import("@/lib/jsonld");
const counts = await import("@/lib/stats/operator-counts");
const numbers = await import("@/lib/board/public-numbers");
const { getLiveBoardInitialState, projectLiveBoard } = await import("@/lib/board/live-projection");

const src = (p: string) => readFileSync(resolve(__dirname, "../..", p), "utf8");

function mkRow(
  rank: number,
  codename: string,
  displayName: string | null,
  pillars: [number, number, number, number],
  snapshotDate: string,
): LeaderboardRow {
  const [input, output, cacheCreate, cacheRead] = pillars;
  return {
    operator: {
      operator_id: `op-${codename}`,
      codename,
      display_name: displayName,
      claimed: true,
      claimed_at: "2026-01-01T00:00:00Z",
      claim_payment_id: null,
      claim_contact: null,
      current_supporter_tier: "free",
      verification_status: "verified",
      primary_domain: "claude",
      account_age_days: 365,
      total_messages_lifetime: 1000,
      isPlaceholder: false,
      handle: null,
      avatar_url: null,
      bio: null,
      links: null,
      location: null,
      profile_visibility: "public",
      status: "active",
    },
    snapshot: {
      signa_rate: 50,
      class_tier: "POWER II",
      compression_ratio: 0.9,
      prompt_complexity: { value: 10, confidence: "low" },
      cross_thread: 0,
      session_depth: 0,
      token_throughput: input + output + cacheCreate + cacheRead,
      signal_force: 0,
      drift_ratio: null,
      sdot_score: null,
      sdrm_score: null,
      movement_24h: 0,
      movement_7d: 0,
      ruleset_version: "1.0",
      snapshot_date: snapshotDate,
      cascade: computeCascadeMetrics({ input, output, cacheCreate, cacheRead }),
    },
    global_rank: rank,
    percentile: 50,
    telemetry: { fresh_input: input, output, cache_read: cacheRead, cache_create: cacheCreate, sessions: 0, turns: 0 },
    window_type: "all_time",
    platform: "claude",
    snapshot_date: snapshotDate,
    window_start: "2025-10-02T00:00:00Z",
    window_end: "2026-10-02T00:00:00Z",
    workflow_mode: "hitl",
    source_submission_id: null,
  } as unknown as LeaderboardRow;
}

/** A claimed board in rank order; the board's #1 is "Board Leader". */
const ROWS: LeaderboardRow[] = [
  mkRow(1, "signal-aaaa000001", "Board Leader", [252_600, 132_800_000, 656_300_000, 33_400_000_000], "2026-11-28"),
  mkRow(2, "signal-bbbb000002", "Second Place", [52_300, 6_600_000, 30_100_000, 1_400_000_000], "2026-11-30"),
  mkRow(3, "signal-cccc000003", null, [1_000_000, 2_000_000, 3_000_000, 20_000_000], "2026-10-02"),
];

beforeEach(() => {
  g.__rows = ROWS;
  g.__calls = [];
  g.__resultCalls = [];
  g.__unavailable = false;
});

describe("SCH-01 board ItemList is a valid summary-page carousel", () => {
  const list = jsonld.leaderboardItemList(
    ROWS.map((r) => ({ codename: r.operator.codename, display_name: r.operator.display_name, rank: r.global_rank })),
    "/board/all",
  );

  it("no ListItem carries both url and item", () => {
    expect(list.itemListElement).toHaveLength(3);
    for (const li of list.itemListElement as Record<string, unknown>[]) {
      expect(li["@type"]).toBe("ListItem");
      expect("url" in li && "item" in li).toBe(false);
    }
  });

  it("each ListItem is position + url (+ plain name) pointing at the profile", () => {
    for (const li of list.itemListElement as Record<string, unknown>[]) {
      expect(Object.keys(li).sort()).toEqual(["@type", "name", "position", "url"]);
      expect(li.url).toMatch(/^https:\/\/[^/]+\/user\/signal-/);
      expect(typeof li.name).toBe("string");
    }
    expect(list.itemListElement.map((li) => li.position)).toEqual([1, 2, 3]);
  });

  it("carries no Person, jobTitle, rating or review", () => {
    expect(JSON.stringify(list)).not.toMatch(/Person|jobTitle|aggregateRating|"review"/);
  });
});

describe("SCH-02 the board Dataset describes the live board, not the study", () => {
  const live = jsonld.liveBoardDataset({
    operatorCount: 22,
    platformCount: 3,
    path: "/board/all",
    asOf: jsonld.latestSnapshotDate(ROWS),
  });
  const text = JSON.stringify(live);

  it("states the live count with its label and the data date", () => {
    expect(live.description).toContain("22 claimed operators ranked on the live board");
    expect(live.description).toContain("across 3 platforms");
    expect(live.dateModified).toBe("2026-11-30");
    expect(live.description).toContain("Data as of 2026-11-30");
  });

  it("claims none of the study's numbers, dates or identity", () => {
    expect(text).not.toContain("1,628");
    expect(text).not.toContain("3,304");
    expect(text).not.toContain("17 platforms");
    expect(text).not.toContain(jsonld.SIGRANK_DATASET_PUBLISHED);
    expect(text).not.toContain("2026-07-13");
    expect(live["@id"]).not.toContain("doi.org");
    expect(live).not.toHaveProperty("datePublished");
    expect(live).not.toHaveProperty("version");
    expect(live.isBasedOn).toEqual({ "@id": "https://doi.org/10.5281/zenodo.21900519" });
  });

  it("omits dateModified when no row carries a snapshot date (never render time)", () => {
    expect(jsonld.latestSnapshotDate([{ snapshot_date: null }, {}])).toBeNull();
    const noDate = jsonld.liveBoardDataset({ operatorCount: 1, path: "/board/all", asOf: null });
    expect(noDate).not.toHaveProperty("dateModified");
    expect(noDate.description).toContain("1 claimed operator ranked on the live board");
  });

  it("the study Dataset keeps its own numbers and is not sameAs the live board", () => {
    const study = jsonld.sigrankDataset();
    expect(study["@id"]).toBe("https://doi.org/10.5281/zenodo.21900519");
    expect(study.description).toContain("1,628 AI operators across 17 platforms");
    expect(study.description).toContain("3,304 models");
    expect(study.sameAs.some((u: string) => u.endsWith("/board/all"))).toBe(false);
  });

  it("only /research emits the study Dataset; board and methodology emit the live one", () => {
    expect(src("app/research/page.tsx")).toContain("sigrankDataset(");
    for (const p of ["app/board/[window]/board-window.tsx", "app/methodology/page.tsx", "app/page.tsx"]) {
      expect(src(p)).not.toContain("sigrankDataset");
    }
    expect(src("app/board/[window]/board-window.tsx")).toContain("liveBoardDataset(");
    expect(src("app/methodology/page.tsx")).toContain("liveBoardDataset(");
  });
});

describe("SCH-03d / SCH-09 entity markup has one spelling and one emitter", () => {
  it("every GitHub URL in structured data uses the account's real casing", () => {
    const all = JSON.stringify([jsonld.organization(), jsonld.sigrankDataset(), jsonld.website()]);
    const accounts = new Set([...all.matchAll(/github\.com\/([^/"]+)/g)].map((m) => m[1]));
    expect([...accounts]).toEqual(["SunrisesIllNeverSee"]);
    for (const p of ["lib/jsonld.ts", "app/docs/integrations/vercel/page.tsx"]) {
      expect(src(p)).not.toContain("SunrisesIllneverSee");
    }
  });

  it("Organization and WebSite are emitted by the root layout only", () => {
    const layout = src("app/layout.tsx");
    expect(layout.match(/<JsonLd /g)).toHaveLength(1);
    expect(layout).toContain("<JsonLd data={[org, website()]} />");
    for (const p of ["app/page.tsx", "app/board/[window]/board-window.tsx"]) {
      expect(src(p)).not.toMatch(/\borganization\(|\bwebsite\(/);
    }
  });
});

describe("AEO-05 operator counts: one source, each with its label", () => {
  it("the four populations are labeled and distinct", () => {
    expect(counts.studyCountLabel()).toBe("1,628 operators in the July 2026 study");
    expect(counts.archiveCountLabel()).toBe("1,642 operators on the frozen July 31, 2026 board");
    expect(counts.liveBoardCountLabel(22)).toBe("22 claimed operators ranked on the live board");
    expect(counts.trackedCountLabel(1662)).toBe(
      "1,662 active operator records tracked in total (unclaimed seed records included)",
    );
  });

  it("the archive count is the archive manifest's own number", () => {
    const manifest = JSON.parse(src("data/history/manifest.json"));
    expect(counts.ARCHIVE_BOARD.operators).toBe(manifest.total_operators);
    expect(counts.ARCHIVE_BOARD.frozenOn).toBe("2026-07-31");
  });

  it("the home hero reads the shared archive count, not a literal", () => {
    const hero = src("components/live/LiveBoardWorkspace.tsx");
    expect(hero).toContain("{archiveCountLabel()}");
    expect(hero).not.toContain("1,642");
    expect(hero).not.toContain("July 2026 field of");
  });

  it("llms.txt and llms-full.txt print labeled counts only", () => {
    for (const p of ["app/llms.txt/route.ts", "app/llms-full.txt/route.ts"]) {
      const s = src(p);
      expect(s).toContain("operatorCountLines(");
      expect(s).not.toMatch(/operators tracked\n/);
      expect(s).not.toContain("17 platforms tracked");
      expect(s).not.toContain("3,304 models measured");
    }
  });

  it("operatorCountLines labels every count and drops the live lines when unavailable", () => {
    const top = numbers.boardSnapshotLines(ROWS, 1)[0];
    const lines = numbers.operatorCountLines({ tracked: 1662, live: { count: 22, asOf: "2026-11-30", top } });
    expect(lines[0]).toBe("- 22 claimed operators ranked on the live board (all-time, data as of 2026-11-30)");
    expect(lines[1]).toMatch(/^- Live board #1 \(claimed operators, all-time\): Board Leader, Yield /);
    expect(lines[2]).toBe("- 1,662 active operator records tracked in total (unclaimed seed records included)");
    expect(lines[3]).toContain("1,628 operators in the July 2026 study");
    expect(lines[3]).toContain("17 platforms, 3,304 models");
    const down = numbers.operatorCountLines({ tracked: 1662, live: null });
    expect(down).toHaveLength(2);
    expect(down.join("\n")).not.toContain("live board");
  });
});

describe("AEO-05 llms-full.txt names the same #1 as the board", () => {
  it("the text surfaces use the board page's exact ranking scope", async () => {
    await getLiveBoardInitialState("all");
    const boardParams = (g.__calls as unknown[])[0];
    expect(numbers.liveBoardScope("all_time")).toEqual(boardParams);
    // key order is the shared cache key
    expect(JSON.stringify(numbers.liveBoardScope("all_time"))).toBe(JSON.stringify(boardParams));
    expect(numbers.liveBoardScope("30d").windowFilter).toBe(true);
  });

  it("#1 in the snapshot equals #1 on the board for the same rows", () => {
    const board = projectLiveBoard(ROWS, [], "all_time");
    const snap = numbers.boardSnapshotLines(ROWS, 10);
    expect(snap[0].name).toBe(board.operators[0].name);
    expect(snap[0].name).toBe("Board Leader");
    expect(snap.map((l) => l.name)).toEqual(board.operators.map((o) => o.name));
    expect(numbers.boardSnapshotMarkdown(ROWS, 10).split("\n")[0]).toMatch(/^\| 1 \| Board Leader \| POWER II \| /);
  });

  it("GET /llms-full.txt prints the board's #1 from the board scope, with labels", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("llms-full.txt must not fetch /api/v1/leaderboard");
    });
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const { GET } = await import("@/app/llms-full.txt/route");
      const body = await (await GET()).text();
      expect(g.__resultCalls).toEqual([numbers.liveBoardScope("all_time")]);
      expect(fetchSpy).not.toHaveBeenCalled();

      const table = body.slice(body.indexOf("## Top operators (live board: claimed operators, all-time, data as of 2026-11-30)"));
      const firstRow = table.split("\n").find((l) => /^\| 1 \| /.test(l));
      expect(firstRow).toContain("| 1 | Board Leader |");

      expect(body).toContain("- 3 claimed operators ranked on the live board (all-time, data as of 2026-11-30)");
      expect(body).toContain("- Live board #1 (claimed operators, all-time): Board Leader, Yield ");
      expect(body).toContain("- 1,662 active operator records tracked in total (unclaimed seed records included)");
      expect(body).toContain("1,628 operators in the July 2026 study");
      // the all-records top Yield is still printed, but labeled as not the board #1
      expect(body).toMatch(/Top Yield across all tracked records, unclaimed seed records included .*Seed Record Leader\)\. This is not the live board #1\./);
      expect(body).not.toMatch(/^- 1,662 operators tracked$/m);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("while the board data is unavailable the snapshot and live count are left out", async () => {
    g.__unavailable = true;
    vi.resetModules();
    const { GET } = await import("@/app/llms-full.txt/route");
    const body = await (await GET()).text();
    expect(body).toContain("Live board snapshot unavailable at generation time");
    expect(body).not.toContain("claimed operators ranked on the live board");
    expect(body).toContain("- 1,662 active operator records tracked in total");
  });
});
