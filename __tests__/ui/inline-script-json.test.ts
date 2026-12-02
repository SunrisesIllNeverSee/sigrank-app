import { describe, expect, it } from "vitest";
import {
  LBW_THEME_INIT,
  THEMES,
  jsonForInlineScript,
} from "@/components/live/utils";

describe("jsonForInlineScript", () => {
  it("escapes characters that could end or break an inline script", () => {
    const out = jsonForInlineScript("</script><!-- & \u2028 \u2029");
    expect(out).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(out)).toBe("</script><!-- & \u2028 \u2029");
  });

  it("round-trips ordinary values unchanged", () => {
    expect(JSON.parse(jsonForInlineScript(THEMES))).toEqual([...THEMES]);
    expect(JSON.parse(jsonForInlineScript({ a: [1, "b"] }))).toEqual({ a: [1, "b"] });
  });

  it("keeps the theme init script free of raw angle brackets in its literals", () => {
    expect(LBW_THEME_INIT).toContain('["green","gold","bone","purple"]');
    expect(LBW_THEME_INIT).not.toContain("</");
  });
});
