// @vitest-environment node
/**
 * __tests__/mcp/behavioral-fixtures.test.ts
 *
 * Behavioral regression fixtures for the SignalAF MCP server.
 * These tests call the domain functions (callTool, readResource, getPrompt)
 * directly with deterministic inputs and compare semantic output fields.
 *
 * Covers spec Section 38: "OLD MCP RESULT = NEW MCP RESULT. Compare
 * meaningful semantic fields rather than transport-specific metadata."
 *
 * Pure-math tools (rank_paste, simulate_change, diagnose_cascade,
 * suggest_improvements, self_improve, rank_if) are tested with frozen
 * canonical inputs. Data-dependent tools (get_leaderboard, get_operator,
 * benchmark_me, etc.) are tested with mocked board data.
 */

import { describe, it, expect, vi } from "vitest";

// ── Mock board data so tools that need Supabase can be tested ────────────────
// The mock returns LeaderboardRow-shaped objects matching lib/board/types.ts.
const mockCascade = {
  yield_: 15000.5,
  leverage: 1800.2,
  velocity: 3.5,
  snr: 0.85,
  dev10x: 3.26,
  construction: 0.5,
  scaleV: 1000,
  costPerMillion: 3.0,
  efficiency: 0.8,
  opRatio: "1.5",
  cascadeStr: "L240-V0.31-S0.24-C0.08",
  nonCompounding: false,
};

const mockOperator = {
  operator_id: "op-test-1",
  codename: "signal-test1",
  display_name: "Test Operator 1",
  claimed: false,
  claimed_at: null,
  claim_payment_id: null,
  claim_contact: null,
  current_supporter_tier: "free" as const,
  verification_status: "verified" as const,
  primary_domain: "claude",
  account_age_days: 30,
  total_messages_lifetime: 1000,
};

const mockSnapshot = {
  signa_rate: 75.5,
  class_tier: "REFINER I" as const,
  compression_ratio: 0.8,
  prompt_complexity: { value: 50, confidence: "exact" as const },
  cross_thread: 30,
  session_depth: 5,
  token_throughput: 1000000,
  signal_force: 80,
  drift_ratio: null,
  cascade: mockCascade,
};

const mockRow = {
  operator: mockOperator,
  snapshot: mockSnapshot,
  global_rank: 1,
  percentile: 99,
  telemetry: {
    fresh_input: 1251211,
    output: 11296121,
    cache_read: 2555179769,
    cache_create: 128196310,
    sessions: 10,
    turns: 50,
  },
  window_type: "30d",
  platform: "claude",
  snapshot_date: "2026-08-01",
};

vi.mock("@/lib/board", () => ({
  getLeaderboard: vi.fn().mockResolvedValue([mockRow, { ...mockRow, operator: { ...mockOperator, codename: "signal-test2", display_name: "Test Operator 2" }, global_rank: 2, percentile: 95 }]),
  getOperator: vi.fn().mockResolvedValue(mockRow),
}));

const { callTool } = await import("@/lib/mcp/tools");
const { readResource } = await import("@/lib/mcp/resources");
const { getPrompt } = await import("@/lib/mcp/prompts");

// ── Frozen canonical inputs ─────────────────────────────────────────────────

const MOSES = {
  input: 1_251_211,
  output: 11_296_121,
  cache_read: 2_555_179_769,
  cache_write: 128_196_310,
};

// ── rank_paste: frozen cascade math ─────────────────────────────────────────

describe("rank_paste behavioral fixtures", () => {
  it("MOSES seed values produce frozen Υ 18436.98", async () => {
    const result = await callTool("rank_paste", MOSES, {} as never);
    const data = JSON.parse(result.content[0].text as string);
    expect(data.yield_).toBeCloseTo(18436.98, 0);
    expect(data.leverage).toBeCloseTo(2042.2, 0);
    expect(data.snr).toBeCloseTo(0.9, 1);
    expect(data.dev10x).toBeCloseTo(3.31, 1);
    expect(data.class).toBe("REFINER I");
    expect(data.non_compounding).toBe(false);
  });

  it("zero input returns null metrics (safe, no crash)", async () => {
    const result = await callTool(
      "rank_paste",
      { input: 0, output: 0, cache_read: 0, cache_write: 0 },
      {} as never,
    );
    const data = JSON.parse(result.content[0].text as string);
    expect(data.yield_).toBeNull();
    expect(data.leverage).toBeNull();
  });

  it("zero cache_write sets non_compounding flag", async () => {
    const result = await callTool(
      "rank_paste",
      { input: 1000, output: 2000, cache_read: 500, cache_write: 0 },
      {} as never,
    );
    const data = JSON.parse(result.content[0].text as string);
    expect(data.non_compounding).toBe(true);
  });

  it("invalid arguments return error result", async () => {
    const result = await callTool(
      "rank_paste",
      { input: "abc", output: 100 },
      {} as never,
    );
    const data = JSON.parse(result.content[0].text as string);
    expect(data.code).toBe("invalid_arguments");
    expect(result.isError).toBe(true);
  });
});

describe("get_sigrank_standard_record behavioral fixtures", () => {
  it("returns the portable five-metric record for complete telemetry", async () => {
    const result = await callTool(
      "get_sigrank_standard_record",
      { ...MOSES, timestamp: "2026-08-27T00:00:00.000Z" },
      {} as never,
    );
    const data = JSON.parse(result.content[0].text as string);
    expect(data.spec).toBe("sigrank/0.1-draft");
    expect(data.telemetry).toEqual(MOSES);
    expect(data.metrics).toEqual({
      yield: 18436.98,
      leverage: 2042.2,
      velocity: 9.028,
      snr: 0.9003,
      dev10x: 3.31,
    });
    expect(data.metrics.construction).toBeUndefined();
  });

  it("preserves unavailable cache telemetry as null", async () => {
    const result = await callTool(
      "get_sigrank_standard_record",
      { input: 100, output: 50, cache_write: null, cache_read: null },
      {} as never,
    );
    const data = JSON.parse(result.content[0].text as string);
    expect(data.telemetry.cache_write).toBeNull();
    expect(data.telemetry.cache_read).toBeNull();
    expect(data.metrics.yield).toBeNull();
    expect(data.metrics.leverage).toBeNull();
    expect(data.metrics.dev10x).toBeNull();
    expect(data.metrics.velocity).toBe(0.5);
    expect(data.metrics.snr).toBe(0.3333);
  });

  it("rejects fractional token counts", async () => {
    const result = await callTool(
      "get_sigrank_standard_record",
      { input: 1.5, output: 1 },
      {} as never,
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("non-negative integer token count");
  });
});

describe("operator_signature compatibility", () => {
  it("adds signature_label while preserving the legacy archetype alias", async () => {
    const result = await callTool("operator_signature", MOSES, {} as never);
    const data = JSON.parse(result.content[0].text as string);
    expect(data.signature_label).toBeDefined();
    expect(data.archetype).toBe(data.signature_label);
  });
});

// ── simulate_change: modified cascade math ──────────────────────────────────

describe("simulate_change behavioral fixtures", () => {
  it("returns simulated metrics with deltas applied", async () => {
    const result = await callTool(
      "simulate_change",
      {
        ...MOSES,
        changes: {
          input: "-100000",
          output: "+50000",
        },
      },
      {} as never,
    );
    const data = JSON.parse(result.content[0].text as string);
    expect(data).toBeDefined();
    // Should have some form of simulated metrics
    expect(data.simulated || data.after || data.result).toBeDefined();
  });
});

// ── diagnose_cascade: diagnostic output ─────────────────────────────────────

describe("diagnose_cascade behavioral fixtures", () => {
  it("returns diagnostic analysis for MOSES seeds", async () => {
    const result = await callTool("diagnose_cascade", MOSES, {} as never);
    const data = JSON.parse(result.content[0].text as string);
    expect(data).toBeDefined();
    // Should contain diagnostic information
    expect(JSON.stringify(data)).toContain("leverage");
  });
});

// ── suggest_improvements: actionable output ────────────────────────────────

describe("suggest_improvements behavioral fixtures", () => {
  it("returns improvement suggestions", async () => {
    const result = await callTool("suggest_improvements", MOSES, {} as never);
    const data = JSON.parse(result.content[0].text as string);
    expect(data).toBeDefined();
  });
});

// ── self_improve: self-improvement output ───────────────────────────────────

describe("self_improve behavioral fixtures", () => {
  it("returns self-improvement analysis", async () => {
    const result = await callTool("self_improve", MOSES, {} as never);
    const data = JSON.parse(result.content[0].text as string);
    expect(data).toBeDefined();
  });
});

// ── rank_if: conditional ranking ────────────────────────────────────────────

describe("rank_if behavioral fixtures", () => {
  it("returns conditional ranking analysis", async () => {
    const result = await callTool(
      "rank_if",
      {
        ...MOSES,
        target_metric: "yield",
      },
      {} as never,
    );
    const data = JSON.parse(result.content[0].text as string);
    expect(data).toBeDefined();
  });
});

// ── get_leaderboard: mocked board data ──────────────────────────────────────

describe("get_leaderboard behavioral fixtures", () => {
  it("returns leaderboard entries from mocked board", async () => {
    const result = await callTool(
      "get_leaderboard",
      { limit: 10, window: "30d" },
      {} as never,
    );
    const data = JSON.parse(result.content[0].text as string);
    expect(data).toBeDefined();
    expect(data.total_operators).toBe(2);
    expect(data.entries).toBeDefined();
    expect(data.entries.length).toBe(2);
    expect(data.entries[0].codename).toBe("signal-test1");
  });
});

// ── get_operator: mocked operator data ──────────────────────────────────────

describe("get_operator behavioral fixtures", () => {
  it("returns operator profile from mocked data", async () => {
    const result = await callTool(
      "get_operator",
      { codename: "signal-test1" },
      {} as never,
    );
    const data = JSON.parse(result.content[0].text as string);
    expect(data).toBeDefined();
    expect(data.codename).toBe("signal-test1");
    expect(data.display_name).toBe("Test Operator 1");
    expect(data.class_tier).toBe("REFINER I");
  });

  it("returns error for missing codename", async () => {
    const result = await callTool(
      "get_operator",
      { codename: "" },
      {} as never,
    );
    const data = JSON.parse(result.content[0].text as string);
    expect(data.code).toBe("invalid_arguments");
    expect(result.isError).toBe(true);
  });
});

// ── Resources: readResource ─────────────────────────────────────────────────

describe("Resource behavioral fixtures", () => {
  it("sigrank://methodology returns text content", async () => {
    const result = await readResource("sigrank://methodology");
    expect(result).not.toBeNull();
    expect(result!.contents.length).toBeGreaterThan(0);
    expect(result!.contents[0].uri).toBe("sigrank://methodology");
    expect(result!.contents[0].text).toBeDefined();
    expect(result!.contents[0].text.length).toBeGreaterThan(0);
  });

  it("sigrank://metrics returns text content", async () => {
    const result = await readResource("sigrank://metrics");
    expect(result).not.toBeNull();
    expect(result!.contents[0].text).toBeDefined();
  });

  it("sigrank://formulas returns text content", async () => {
    const result = await readResource("sigrank://formulas");
    expect(result).not.toBeNull();
    expect(result!.contents[0].text).toBeDefined();
  });

  it("sigrank://platforms returns text content", async () => {
    const result = await readResource("sigrank://platforms");
    expect(result).not.toBeNull();
    expect(result!.contents[0].text).toBeDefined();
  });

  it("sigrank://classes returns text content", async () => {
    const result = await readResource("sigrank://classes");
    expect(result).not.toBeNull();
    expect(result!.contents[0].text).toBeDefined();
  });

  it("sigrank://benchmarks returns text content from mocked board", async () => {
    const result = await readResource("sigrank://benchmarks");
    expect(result).not.toBeNull();
    expect(result!.contents[0].text).toBeDefined();
  });

  it("unknown resource returns null", async () => {
    const result = await readResource("sigrank://nonexistent");
    expect(result).toBeNull();
  });
});

// ── Prompts: getPrompt ──────────────────────────────────────────────────────

describe("Prompt behavioral fixtures", () => {
  it("benchmark-my-operator returns messages", () => {
    const result = getPrompt("benchmark-my-operator", {
      input: "1000000",
      output: "5000000",
      cache_read: "8000000",
      cache_write: "2000000",
    });
    expect(result).not.toBeNull();
    expect(result!.messages.length).toBeGreaterThan(0);
    expect(result!.messages[0].role).toBe("user");
    expect(result!.messages[0].content.text).toBeDefined();
  });

  it("how-do-i-reach-top-10 returns messages", () => {
    const result = getPrompt("how-do-i-reach-top-10", {
      input: "1000000",
      output: "5000000",
      cache_read: "8000000",
      cache_write: "2000000",
      target_percentile: "90",
    });
    expect(result).not.toBeNull();
    expect(result!.messages.length).toBeGreaterThan(0);
  });

  it("explain-my-signature returns messages", () => {
    const result = getPrompt("explain-my-signature", {
      input: "1000000",
      output: "5000000",
      cache_read: "8000000",
      cache_write: "2000000",
    });
    expect(result).not.toBeNull();
    expect(result!.messages.length).toBeGreaterThan(0);
  });

  it("diagnose-inefficiency returns messages", () => {
    const result = getPrompt("diagnose-inefficiency", {
      input: "1000000",
      output: "5000000",
    });
    expect(result).not.toBeNull();
    expect(result!.messages.length).toBeGreaterThan(0);
  });

  it("field-anomaly-report returns messages", () => {
    const result = getPrompt("field-anomaly-report", { window: "30d" });
    expect(result).not.toBeNull();
    expect(result!.messages.length).toBeGreaterThan(0);
  });

  it("measure-yourself names the stateless tools, the four counts and the guardrails", () => {
    const result = getPrompt("measure-yourself", { input: "100", output: "50", cache_read: "900" });
    expect(result).not.toBeNull();
    const text = result!.messages[0].content.text;
    for (const tool of ["rank_paste", "benchmark_me", "rank_windows"]) expect(text).toContain(tool);
    for (const key of ["input", "output", "cache_read", "cache_write"]) expect(text).toContain(key);
    expect(text).toContain("cache_write: unknown");
    expect(getPrompt("measure-yourself", { input: " 5 ", output: "abc", cache_read: null as never })!.messages[0].content.text).toMatch(/input: 5\n  output: unknown\n  cache_read: unknown/);
    expect(text).toMatch(/no install/i);
    expect(text).toMatch(/no device enrollment/i);
    expect(text).toMatch(/no telemetry/i);
    expect(text).toMatch(/nothing you send is stored/i);
    expect(text).toMatch(/source of every number/i);
    expect(text).toMatch(/limitations/i);
    // canon metric names only
    for (const name of ["Yield", "SNR", "Leverage", "Velocity", "10xDEV"]) expect(text).toContain(name);
  });

  it("measure-yourself is listed with optional arguments", async () => {
    const { PROMPTS } = await import("@/lib/mcp/prompts");
    const p = PROMPTS.find((x) => x.name === "measure-yourself");
    expect(p).toBeDefined();
    expect(p!.arguments.every((arg) => arg.required === false)).toBe(true);
  });

  it("unknown prompt returns null", () => {
    const result = getPrompt("nonexistent-prompt", {});
    expect(result).toBeNull();
  });
});

// ── benchmark_me: thin field ────────────────────────────────────────────────

describe("benchmark_me thin field", () => {
  async function thin(window: string, rows: number) {
    const { getLeaderboard } = await import("@/lib/board");
    vi.mocked(getLeaderboard).mockResolvedValueOnce(Array.from({ length: rows }, () => mockRow) as never);
    const result = await callTool("benchmark_me", { ...MOSES, window }, {} as never);
    return JSON.parse(result.content[0].text as string);
  }

  it("plural: states personal metrics are valid, comparison unavailable, with the exact count", async () => {
    const data = await thin("90d", 3);
    expect(data.code).toBe("insufficient_field");
    expect(data.cascade.yield_).toBeCloseTo(18436.98, 0);
    expect(data.message).toMatch(/personal metrics .*valid/i);
    expect(data.message).toMatch(/field comparison is unavailable/i);
    expect(data.message).toMatch(/too few operators are on the 90d board: 3 compounding operators \(at least 5/);
  });

  it("singular: one operator reads '1 compounding operator'", async () => {
    const data = await thin("7d", 1);
    expect(data.message).toMatch(/: 1 compounding operator \(at least 5/);
    expect(data.message).not.toMatch(/1 compounding operators/);
  });
});

// ── Tool catalog integrity ──────────────────────────────────────────────────

describe("Tool catalog integrity", () => {
  it("TOOLS array has exactly 16 tools", async () => {
    const { TOOLS } = await import("@/lib/mcp/tools");
    expect(TOOLS.length).toBe(16);
  });

  it("all tools have required fields", async () => {
    const { TOOLS } = await import("@/lib/mcp/tools");
    for (const tool of TOOLS) {
      expect(tool.name).toBeDefined();
      expect(tool.description).toBeDefined();
      expect(tool.inputSchema).toBeDefined();
      expect(tool.annotations).toBeDefined();
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.annotations.destructiveHint).toBe(false);
    }
  });

  it("RESOURCES array has exactly 8 resources", async () => {
    const { RESOURCES } = await import("@/lib/mcp/resources");
    expect(RESOURCES.length).toBe(8);
  });

  it("PROMPTS array has exactly 6 prompts", async () => {
    const { PROMPTS } = await import("@/lib/mcp/prompts");
    expect(PROMPTS.length).toBe(6);
  });
});

// ── Regression: null display_name must not break the declared outputSchema ──
// PostHog 2026-10-01: get_leaderboard failed output validation because entries
// with a null display_name violated `display_name: string`. Unnamed operators
// now fall back to their codename (the website shows the codename for them).

describe("null display_name regression", () => {
  it("get_leaderboard coalesces null display_name to codename (string)", async () => {
    const { getLeaderboard } = await import("@/lib/board");
    const nameless = { ...mockRow, operator: { ...mockOperator, codename: "signal-nameless", display_name: null } };
    vi.mocked(getLeaderboard).mockResolvedValueOnce([nameless] as never);
    const result = await callTool("get_leaderboard", {}, {} as never);
    const data = JSON.parse(result.content[0].text as string);
    expect(data.entries).toHaveLength(1);
    expect(typeof data.entries[0].display_name).toBe("string");
    expect(data.entries[0].display_name).toBe("signal-nameless");
  });

  it("get_operator coalesces blank display_name to codename", async () => {
    const { getOperator } = await import("@/lib/board");
    const nameless = { ...mockRow, operator: { ...mockOperator, codename: "signal-nameless", display_name: "   " } };
    vi.mocked(getOperator).mockResolvedValueOnce(nameless as never);
    const result = await callTool("get_operator", { codename: "signal-nameless" }, {} as never);
    const data = JSON.parse(result.content[0].text as string);
    expect(data.display_name).toBe("signal-nameless");
  });
});

// ── Self-correcting errors for rank_paste / benchmark_me ────────────────────

describe("pillar argument errors are self-correcting", () => {
  it("rank_paste names missing fields and shows an example", async () => {
    const result = await callTool("rank_paste", { input: 100 }, {} as never);
    expect(result.isError).toBe(true);
    const msg = JSON.parse(result.content[0].text as string).message as string;
    expect(msg).toContain("non-negative finite numbers");
    expect(msg).toContain("Missing: output, cache_read, cache_write");
    expect(msg).toContain('"cache_write"');
  });

  it("rank_paste names fields sent as strings", async () => {
    const result = await callTool(
      "rank_paste",
      { input: "100", output: 1, cache_read: 1, cache_write: 1 },
      {} as never,
    );
    const msg = JSON.parse(result.content[0].text as string).message as string;
    expect(msg).toContain("input is a string");
  });

  it("benchmark_me gives the same guidance and mentions codename", async () => {
    const result = await callTool("benchmark_me", { input: 100 }, {} as never);
    expect(result.isError).toBe(true);
    const msg = JSON.parse(result.content[0].text as string).message as string;
    expect(msg).toContain("Missing: output, cache_read, cache_write");
    expect(msg).toContain("codename");
  });

  it("negative numbers get a number message, not a string message", async () => {
    const result = await callTool("rank_paste", { input: -5, output: 1, cache_read: 1, cache_write: 1 }, {} as never);
    const msg = JSON.parse(result.content[0].text as string).message as string;
    expect(msg).toContain("input must be a non-negative number");
    expect(msg).not.toContain("not a string");
  });

  it("string values get the string message", async () => {
    const result = await callTool("rank_paste", { input: "5", output: 1, cache_read: 1, cache_write: 1 }, {} as never);
    const msg = JSON.parse(result.content[0].text as string).message as string;
    expect(msg).toContain("input is a string: send a JSON number, not a string.");
  });

  it("benchmark_me builds the codename alternative into the message (no dangling suffix)", async () => {
    const result = await callTool("benchmark_me", { input: 1 }, {} as never);
    const msg = JSON.parse(result.content[0].text as string).message as string;
    expect(msg).toContain("either a codename or the four fields");
    expect(msg.trim().endsWith("}.")).toBe(true);
    expect(msg).not.toContain("Or provide a codename instead");
  });

  it("generic callers get no location advice", async () => {
    const { pillarErrorMessage } = await import("@/lib/mcp/tools");
    expect(pillarErrorMessage({ input: 1 })).not.toContain("top level");
  });

  it("display_name that sanitizes to empty falls back to codename", async () => {
    const { getLeaderboard } = await import("@/lib/board");
    const zw = { ...mockRow, operator: { ...mockOperator, codename: "signal-zw", display_name: "\u200b\u0007 " } };
    vi.mocked(getLeaderboard).mockResolvedValueOnce([zw] as never);
    const result = await callTool("get_leaderboard", {}, {} as never);
    expect(JSON.parse(result.content[0].text as string).entries[0].display_name).toBe("signal-zw");
  });

  it("descriptions state the required shape with an example", async () => {
    const { TOOLS } = await import("@/lib/mcp/tools");
    for (const name of ["rank_paste", "benchmark_me"]) {
      const t = TOOLS.find((x) => x.name === name)!;
      expect(t.description).toContain("cache_write");
      expect(t.description).toMatch(/Example|e\.g\./);
    }
  });
});

// Validate actual dispatcher payloads with the same JSON Schema adapter used
// by the SDK; this catches output contracts that turn a valid call into an error.
describe("advertised result schemas", () => {
  it("validates all sixteen tool payloads, with a populated field", async () => {
    const { TOOLS } = await import("@/lib/mcp/tools");
    const { getLeaderboard } = await import("@/lib/board");
    vi.mocked(getLeaderboard).mockResolvedValue(Array.from({ length: 8 }, (_, i) => ({ ...mockRow, operator: { ...mockOperator, codename: `schema-${i}` }, global_rank: i + 1 })) as never);
    const { fromJsonSchema } = await import("@modelcontextprotocol/server");
    const pillars = { input: 1000, output: 200, cache_read: 10000, cache_write: 100 };
    for (const tool of TOOLS) {
      const args = tool.name === "rank_windows" ? { "30d": pillars }
        : tool.name === "operator_gap" ? Object.fromEntries(Object.entries(pillars).flatMap(([key, value]) => [[`a_${key}`, value], [`b_${key}`, value * 2]]))
        : { ...pillars, window: "schema-contract", codename: "signal-test1", changes: { output: "+100" }, target_percentile: 90 };
      const raw = await callTool(tool.name, args, undefined!);
      expect(raw.isError, tool.name).not.toBe(true);
      const data = JSON.parse(raw.content[0].text!);
      const schema = fromJsonSchema(tool.outputSchema as Record<string, unknown>);
      const validation = await schema["~standard"].validate(data);
      expect(validation.issues, `${tool.name}: ${JSON.stringify(data)}`).toBeUndefined();
      expect((await schema["~standard"].validate("not an object")).issues, tool.name).toBeDefined();
      if (["benchmark_me", "field_anomaly", "compare_to_field"].includes(tool.name)) {
        expect((await schema["~standard"].validate({ code: "insufficient_field", message: "Only two compounding operators." })).issues, tool.name).toBeUndefined();
      }
    }
  });
});

it("suggests a working example call for every tool without required fields", async () => {
  const { TOOLS, EXAMPLE_ARGUMENTS } = await import("@/lib/mcp/tools");
  const { validationHelp } = await import("@/lib/mcp/lenient-schema");
  const { getLeaderboard } = await import("@/lib/board");
  vi.mocked(getLeaderboard).mockResolvedValue(Array.from({ length: 8 }, (_, i) => ({ ...mockRow, operator: { ...mockOperator, codename: `example-${i}` }, global_rank: i + 1 })) as never);
  const tools = TOOLS.filter((t) => !(t.inputSchema as { required?: readonly string[] }).required?.length);
  expect(tools.length).toBeGreaterThan(0);
  for (const tool of tools) {
    const help = validationHelp(tool.name, tool.inputSchema as Record<string, unknown>, EXAMPLE_ARGUMENTS[tool.name]);
    const example = JSON.parse(help.split(`Example call: ${tool.name} `)[1]);
    const raw = await callTool(tool.name, example, undefined!);
    expect(raw.isError, `${tool.name}: ${raw.content[0].text}`).not.toBe(true);
  }
});

it("describes every advertised input property, including nested pillars", async () => {
  const { TOOLS } = await import("@/lib/mcp/tools");
  const check = (schema: Record<string, unknown>, path: string) => {
    for (const [key, value] of Object.entries((schema.properties ?? {}) as Record<string, Record<string, unknown>>)) {
      expect(value.description, `${path}.${key}`).toEqual(expect.any(String));
      expect((value.description as string).length, `${path}.${key}`).toBeGreaterThan(10);
      check(value, `${path}.${key}`);
    }
  };
  for (const tool of TOOLS) check(tool.inputSchema as Record<string, unknown>, tool.name);
});
