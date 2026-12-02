import { describe, expect, it } from "vitest";
import { reviewPath } from "@/lib/review/review-path";

const origin = "https://signalaf.com";

describe("reviewPath", () => {
  it("keeps same-site paths with query and hash", () => {
    expect(reviewPath("/compare?a=1#x", origin)).toBe("/compare?a=1#x");
    expect(reviewPath("https://signalaf.com/board/all", origin)).toBe("/board/all");
  });

  it("rejects other origins and the editor", () => {
    expect(reviewPath("https://evil.example/x", origin)).toBeNull();
    expect(reviewPath("//evil.example/x", origin)).toBeNull();
    expect(reviewPath("javascript:alert(1)", origin)).toBeNull();
    expect(reviewPath("/editor", origin)).toBeNull();
    expect(reviewPath("https://signalaf.com//editor", origin)).toBeNull();
  });

  it("never returns a protocol-relative path", () => {
    expect(reviewPath("https://signalaf.com//evil.example/x", origin)).toBe("/evil.example/x");
    expect(reviewPath("https://signalaf.com///evil.example", origin)).toBe("/evil.example");
  });
});

describe("reviewPath editor check", () => {
  it("blocks encoded and case variants of the editor", () => {
    expect(reviewPath("/%65ditor", origin)).toBeNull();
    expect(reviewPath("/EDITOR/x", origin)).toBeNull();
  });

  it("allows routes that only start with the same letters", () => {
    expect(reviewPath("/editorial", origin)).toBe("/editorial");
  });
});
