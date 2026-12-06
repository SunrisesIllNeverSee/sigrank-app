import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/infra/distributed-rate-limit", () => ({
  checkDistributedRateLimit: vi.fn(),
}));

const { apiKeyValid } = await import("@/lib/infra/api-gate");

const req = (key?: string) =>
  ({ headers: new Headers(key === undefined ? {} : { "x-api-key": key }) }) as unknown as NextRequest;

afterEach(() => vi.unstubAllEnvs());

describe("apiKeyValid", () => {
  it("accepts the configured key and rejects anything else", () => {
    vi.stubEnv("SIGRANK_API_KEY", "correct-horse-battery-staple");
    expect(apiKeyValid(req("correct-horse-battery-staple"))).toBe(true);
    expect(apiKeyValid(req("correct-horse-battery-stapl"))).toBe(false);
    expect(apiKeyValid(req("x"))).toBe(false);
    expect(apiKeyValid(req("correct-horse-battery-staple-extra"))).toBe(false);
    expect(apiKeyValid(req(""))).toBe(false);
    expect(apiKeyValid(req())).toBe(false);
  });

  it("rejects values longer than the compare window", () => {
    const key = "k".repeat(600);
    vi.stubEnv("SIGRANK_API_KEY", key);
    expect(apiKeyValid(req(key))).toBe(false);
    expect(apiKeyValid(req("k".repeat(512) + "x".repeat(88)))).toBe(false);
  });

  it("rejects every request when no key is configured", () => {
    vi.stubEnv("SIGRANK_API_KEY", "");
    expect(apiKeyValid(req(""))).toBe(false);
    expect(apiKeyValid(req("anything"))).toBe(false);
  });
});
