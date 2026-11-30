import { describe, it, expect } from "vitest";
import { withOG, fitTitle, TITLE_BUDGET } from "@/lib/seo";

const rendered = (m: ReturnType<typeof withOG>) => {
  const t = m.title as string | { absolute: string } | undefined;
  return typeof t === "string" ? `${t} · SigRank SignalAF` : t!.absolute;
};

describe("withOG title budget", () => {
  it("keeps short titles on the default template", () => {
    expect(withOG({ title: "Short", description: "d", path: "/x" }).title).toBe("Short");
  });
  it("swaps to the short brand when that fits", () => {
    const title = "A".repeat(TITLE_BUDGET - 12);
    const m = withOG({ title, description: "d", path: "/x" });
    expect(rendered(m)).toBe(`${title} · SignalAF`);
    expect(rendered(m).length).toBeLessThanOrEqual(TITLE_BUDGET);
  });
  it("drops the brand when even the short one cannot fit; OG title unchanged", () => {
    const title = "B".repeat(TITLE_BUDGET - 2);
    const m = withOG({ title, description: "d", path: "/x" });
    expect(rendered(m)).toBe(title);
    expect((m.openGraph as { title: string }).title).toBe(title);
  });
  it("explicit titleAbsolute wins", () => {
    const m = withOG({ title: "C".repeat(80), titleAbsolute: "Mine", description: "d", path: "/x" });
    expect(rendered(m)).toBe("Mine");
  });
  it("fitTitle returns undefined when the default fits", () => {
    expect(fitTitle("Short")).toBeUndefined();
  });
});
