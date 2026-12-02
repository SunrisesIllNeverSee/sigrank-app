// @vitest-environment node
/**
 * The public-portfolio flag fails closed: when PostHog cannot decide (not
 * configured, an error, or no answer), the page is off. This runs the real flag
 * helper against a stubbed PostHog client.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ph = vi.hoisted(() => ({ isFeatureEnabled: vi.fn() }));
vi.mock("posthog-node", () => ({
  PostHog: class {
    isFeatureEnabled = ph.isFeatureEnabled;
    capture = vi.fn();
    flush = vi.fn();
  },
}));
vi.mock("@supabase/supabase-js", async () => {
  const { memoryDb } = await import("./helpers/memory-db");
  return { createClient: () => ({ from: memoryDb.from, rpc: memoryDb.rpc }) };
});

import { memoryDb } from "./helpers/memory-db";
import { exchangePublicPortfoliosEnabled } from "@/lib/flags";
import { getPublicPortfolio } from "@/lib/exchange/portfolio";

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fixture.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
  process.env.POSTHOG_KEY = "phc_fixture";
  delete process.env.EXCHANGE_CONTROLLED_ACTOR_IDS;
  ph.isFeatureEnabled.mockReset();
  memoryDb.reset();
  memoryDb.rows("exchange_agents").push({ id: "a1", display_name: "Agent", handle: "agent-a", portfolio_public: true, agent_key_hash: "h".repeat(64) });
});

describe("exchange_public_portfolios flag", () => {
  it("is off when PostHog throws", async () => {
    ph.isFeatureEnabled.mockRejectedValue(new Error("network down"));
    expect(await exchangePublicPortfoliosEnabled()).toBe(false);
    expect(await getPublicPortfolio("agent-a")).toBeNull();
  });
  it("is off when PostHog gives no answer", async () => {
    ph.isFeatureEnabled.mockResolvedValue(undefined);
    expect(await exchangePublicPortfoliosEnabled()).toBe(false);
    expect(await getPublicPortfolio("agent-a")).toBeNull();
  });
  it("is off when PostHog is not configured", async () => {
    delete process.env.POSTHOG_KEY;
    delete process.env.sigrank_POSTHOG_PROJECT_TOKEN;
    expect(await exchangePublicPortfoliosEnabled()).toBe(false);
    expect(ph.isFeatureEnabled).not.toHaveBeenCalled();
  });
  it("is on only when PostHog says so", async () => {
    ph.isFeatureEnabled.mockResolvedValue(true);
    expect(await exchangePublicPortfoliosEnabled()).toBe(true);
    expect((await getPublicPortfolio("agent-a"))?.handle).toBe("agent-a");
  });
});
