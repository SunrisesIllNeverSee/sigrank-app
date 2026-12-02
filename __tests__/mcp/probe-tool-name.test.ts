import { describe, expect, it } from "vitest";
import { isProbeCall, isProbeRequest } from "@/lib/mcp/traffic";

describe("probe tool-name matching", () => {
  it.each([
    "__mcp_index_nonexistent__",
    "nonexistent_tool",
    "authprobe",
    "__x__probe__",
    "Probe",
  ])("treats %s as a probe tool", (tool) => {
    expect(isProbeCall("", "", tool)).toBe(true);
    expect(isProbeRequest("", "", tool)).toBe(true);
  });

  it("does not flag ordinary tool names", () => {
    expect(isProbeCall("", "", "get_leaderboard")).toBe(false);
  });

  it("stays fast on long adversarial tool names", () => {
    const name = "__" + "nonexist".repeat(20000);
    const start = Date.now();
    isProbeCall("", "", name);
    expect(Date.now() - start).toBeLessThan(200);
  });
});
