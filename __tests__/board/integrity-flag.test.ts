import { describe, it, expect, vi } from "vitest";

const { spy } = vi.hoisted(() => ({
  spy: vi.fn(async (_id: string, _flag: string, fallback: boolean) => fallback),
}));
vi.mock("@/lib/infra/posthog/server", () => ({ isFeatureEnabledServer: spy }));

import { integrityMarkEnabled, FLAG_INTEGRITY_MARK } from "@/lib/flags";

describe("integrity_mark flag", () => {
  it("defaults OFF (fails closed when PostHog cannot decide)", async () => {
    expect(await integrityMarkEnabled()).toBe(false);
    expect(spy).toHaveBeenCalledWith("site-wide", FLAG_INTEGRITY_MARK, false);
  });
});
