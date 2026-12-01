// MEAS-01 regression: the first $pageview of a page load must not be lost while
// posthog-js is still being dynamically imported. posthog-js is fully mocked, so
// nothing is ever sent to a real PostHog project.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import React from "react";

const mocks = vi.hoisted(() => {
  const ph = {
    init: vi.fn(),
    capture: vi.fn(),
    register: vi.fn(),
    identify: vi.fn(),
    reset: vi.fn(),
    get_distinct_id: vi.fn(() => "anon"),
  };
  let release: () => void = () => {};
  let gate: Promise<void> = Promise.resolve();
  const arm = () => {
    gate = new Promise<void>((r) => {
      release = r;
    });
  };
  return { ph, arm, release: () => release(), getGate: () => gate, nav: { pathname: "/", search: "" } };
});

// Late-resolving module: the dynamic import only settles after release().
vi.mock("posthog-js", async () => {
  await mocks.getGate();
  return { default: mocks.ph };
});
vi.mock("next/navigation", () => ({
  usePathname: () => mocks.nav.pathname,
  // Stable identity per value, like Next's real hook, so rerenders do not look like navigations.
  useSearchParams: () => {
    const c = (mocks.nav as { _c?: [string, URLSearchParams] })._c;
    if (c && c[0] === mocks.nav.search) return c[1];
    const v = new URLSearchParams(mocks.nav.search);
    (mocks.nav as { _c?: [string, URLSearchParams] })._c = [mocks.nav.search, v];
    return v;
  },
}));
vi.mock("@/components/analytics/PostHogIdentify", () => ({ PostHogIdentify: () => null }));

const flush = () => new Promise((r) => setTimeout(r, 0));

async function load() {
  vi.resetModules();
  return {
    client: await import("@/lib/infra/posthog/client"),
    provider: await import("@/components/analytics/PostHogProvider"),
  };
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test_key");
  Object.values(mocks.ph).forEach((f) => f.mockClear());
  mocks.nav.pathname = "/";
  mocks.nav.search = "";
  mocks.arm();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const pageviews = () => mocks.ph.capture.mock.calls.filter((c) => c[0] === "$pageview");

describe("PostHog first pageview (MEAS-01)", () => {
  it("captures the first pageview exactly once, after init, when the SDK loads late", async () => {
    const { provider } = await load();
    const view = render(<provider.PostHogProvider>x</provider.PostHogProvider>);
    await flush();
    // SDK still loading: nothing may have reached the real instance yet.
    expect(mocks.ph.capture).not.toHaveBeenCalled();
    mocks.release();
    await flush();
    expect(mocks.ph.init).toHaveBeenCalledTimes(1);
    expect(pageviews()).toHaveLength(1);
    // init must happen before the replayed capture
    expect(mocks.ph.init.mock.invocationCallOrder[0]).toBeLessThan(mocks.ph.capture.mock.invocationCallOrder[0]);
    // no duplicate on a plain rerender
    view.rerender(<provider.PostHogProvider>y</provider.PostHogProvider>);
    await flush();
    expect(pageviews()).toHaveLength(1);
  });

  it("captures a later route change exactly once, directly", async () => {
    const { provider } = await load();
    const view = render(<provider.PostHogProvider>x</provider.PostHogProvider>);
    mocks.release();
    await flush();
    expect(pageviews()).toHaveLength(1);
    mocks.nav.pathname = "/compare";
    view.rerender(<provider.PostHogProvider>x</provider.PostHogProvider>);
    await flush();
    expect(pageviews()).toHaveLength(2);
    expect(pageviews()[1][1].$current_url).toContain(window.location.hostname);
  });

  it("sends and retains nothing when no project key is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_sigrank_POSTHOG_PROJECT_TOKEN", "");
    const { provider, client } = await load();
    render(<provider.PostHogProvider>x</provider.PostHogProvider>);
    mocks.release();
    await flush();
    client.posthog.capture("late");
    await flush();
    expect(mocks.ph.init).not.toHaveBeenCalled();
    expect(mocks.ph.capture).not.toHaveBeenCalled();
  });

  it("queues register/identify in order and does not queue value-returning methods", async () => {
    const { client } = await load();
    const p = client.initPostHog();
    client.posthog.register({ utm_source: "g" });
    client.posthog.capture("a");
    client.posthog.identify("codename");
    expect(client.posthog.get_distinct_id()).toBeUndefined();
    mocks.release();
    await p;
    expect(mocks.ph.register).toHaveBeenCalledWith({ utm_source: "g" });
    expect(mocks.ph.capture).toHaveBeenCalledWith("a");
    expect(mocks.ph.identify).toHaveBeenCalledWith("codename");
    expect(mocks.ph.get_distinct_id).not.toHaveBeenCalled();
    // after init, calls go straight through
    client.posthog.capture("b");
    expect(mocks.ph.capture).toHaveBeenLastCalledWith("b");
  });

  it("bounds the queue and drops the oldest calls", async () => {
    const { client } = await load();
    const p = client.initPostHog();
    const extra = 7;
    for (let i = 0; i < client.MAX_QUEUED_CALLS + extra; i++) client.posthog.capture(`e${i}`);
    mocks.release();
    await p;
    expect(mocks.ph.capture).toHaveBeenCalledTimes(client.MAX_QUEUED_CALLS);
    expect(mocks.ph.capture.mock.calls[0][0]).toBe(`e${extra}`);
    expect(mocks.ph.capture.mock.calls.at(-1)![0]).toBe(`e${client.MAX_QUEUED_CALLS + extra - 1}`);
  });

  it("returns to no-ops when the SDK chunk fails to load: nothing queues afterwards", async () => {
    vi.resetModules();
    vi.doMock("posthog-js", () => {
      throw new Error("chunk load failed");
    });
    const client = await import("@/lib/infra/posthog/client");
    client.posthog.capture("before"); // not initialised yet: no-op, not queued
    const p = client.initPostHog();
    client.posthog.capture("during");
    expect(client.queuedCallCount()).toBe(1);
    await p;
    expect(client.queuedCallCount()).toBe(0);
    for (let i = 0; i < client.MAX_QUEUED_CALLS * 2; i++) client.posthog.capture(`late${i}`);
    client.posthog.identify("x");
    expect(client.queuedCallCount()).toBe(0);
    expect(mocks.ph.init).not.toHaveBeenCalled();
    expect(mocks.ph.capture).not.toHaveBeenCalled();
  });
});
