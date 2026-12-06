import { describe, expect, it } from "vitest";
import { stripHtmlTags } from "@/lib/editorial/strip-tags";

describe("stripHtmlTags", () => {
  it("removes ordinary tags and keeps text", () => {
    expect(stripHtmlTags("Hello <b>bold</b> world")).toBe("Hello bold world");
  });

  it("does not let a removed inner tag reassemble an outer one", () => {
    for (const input of ["<scr<b>ipt>alert(1)", "<<a>b>x", "<<<a>>b>c", "<a<a>>x"]) {
      expect(stripHtmlTags(input)).not.toMatch(/<[a-zA-Z!/]/);
    }
  });

  it("leaves text without tags untouched", () => {
    expect(stripHtmlTags("plain text 1 < 2")).toBe("plain text 1 < 2");
  });
});

describe("stripHtmlTags plain comparisons", () => {
  it("keeps text between a lone < and >", () => {
    expect(stripHtmlTags("Rank < 5 and score > 3")).toBe("Rank < 5 and score > 3");
  });
});
