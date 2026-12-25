// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import type { NextRequest } from "next/server";

vi.mock("@/lib/board", () => ({ getLeaderboard: vi.fn().mockResolvedValue([]), getOperator: vi.fn().mockResolvedValue(null) }));

const { callTool, TOOLS } = await import("@/lib/mcp/tools");

const call = async (name: string, args: Record<string, unknown>) => {
  const out = (await callTool(name, args, {} as NextRequest)) as { isError?: boolean; content: { text: string }[] };
  return { isError: out.isError, body: JSON.parse(out.content[0].text) as { code: string; message: string } };
};

describe("codename guidance", () => {
  it.each([
    ["get_operator", { codename: "nobody" }],
    ["benchmark_me", { codename: "nobody" }],
    ["operator_gap", { a_codename: "nobody", b_codename: "other" }],
  ])("%s points an unknown codename to get_leaderboard", async (name, args) => {
    const { isError, body } = await call(name, args);
    expect(isError).toBe(true);
    expect(body.code).toBe("operator_not_found");
    expect(body.message).toContain('"nobody"');
    expect(body.message).toContain("get_leaderboard");
  });

  it("operator_gap called with nothing says how to find codenames", async () => {
    const { body } = await call("operator_gap", {});
    expect(body.code).toBe("invalid_arguments");
    expect(body.message).toContain("a_codename (call get_leaderboard");
  });

  it("operator_gap's description shows example inputs that match its schema", () => {
    const tool = TOOLS.find((t) => t.name === "operator_gap")!;
    const example = JSON.parse(tool.description.match(/\{.*\}/)![0]) as Record<string, string>;
    const properties = (tool.inputSchema as { properties: Record<string, unknown> }).properties;
    expect(Object.keys(example)).toEqual(["a_codename", "b_codename"]);
    for (const key of Object.keys(example)) expect(properties).toHaveProperty(key);
  });
});
