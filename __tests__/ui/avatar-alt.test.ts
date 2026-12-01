import { describe, it, expect } from "vitest";
import { avatarAlt } from "@/lib/ui/avatar-alt";
describe("avatarAlt", () => {
  it("uses the name", () => expect(avatarAlt("xoxo")).toBe("xoxo avatar"));
  it("falls back for missing or blank names", () => {
    expect(avatarAlt(undefined)).toBe("Operator avatar");
    expect(avatarAlt(null)).toBe("Operator avatar");
    expect(avatarAlt("  ")).toBe("Operator avatar");
  });
});
