import type posthogType from "posthog-js";

// Module-level guard so init runs exactly once per page load, independent of
// posthog-js internals (avoids relying on the undocumented `__loaded` flag).
let initialized = false;

// The real posthog instance — null until dynamically imported + initialized.
let realPosthog: typeof posthogType | null = null;

// Set when the dynamic import fails (offline, blocker). The proxy then goes back
// to plain no-ops so nothing is queued that could never be flushed.
let loadFailed = false;

// Fire-and-forget methods that are safe to defer. Calls made before the lazy
// import resolves are queued and replayed in order right after `init`, so the
// first `$pageview` of a page load is no longer lost (MEAS-01). Methods that
// return a value (get_distinct_id, isFeatureEnabled, ...) are NOT queued: they
// keep returning undefined until the SDK is ready.
const QUEUED_METHODS = new Set([
  "capture",
  "captureException",
  "register",
  "register_once",
  "identify",
  "reset",
  "group",
  "setPersonProperties",
]);

/** Upper bound on deferred calls; the oldest call is dropped past this. */
export const MAX_QUEUED_CALLS = 50;

type QueuedCall = { method: string; args: unknown[] };
let pending: QueuedCall[] = [];

/** True when a project key is configured (standard name or the Vercel integration name). */
export function hasPostHogKey(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_POSTHOG_KEY || process.env.NEXT_PUBLIC_sigrank_POSTHOG_PROJECT_TOKEN,
  );
}

/** Number of calls waiting for the SDK (exposed for tests). */
export function queuedCallCount(): number {
  return pending.length;
}

function flushPending(ph: typeof posthogType) {
  const calls = pending;
  pending = [];
  for (const { method, args } of calls) {
    try {
      (ph as unknown as Record<string, (...a: unknown[]) => unknown>)[method](...args);
    } catch {
      /* analytics must never throw into the app */
    }
  }
}

/**
 * Lazy proxy: forwards calls to the real posthog once loaded. Before that,
 * side-effect calls (capture, register, identify, reset, ...) are queued
 * (bounded) and replayed after init, but only once initPostHog() has started,
 * so with no project key nothing is retained and nothing is sent. Everything
 * else no-ops. posthog-js (217KB) stays out of the initial bundle.
 */
const posthog = new Proxy({} as typeof posthogType, {
  get(_target, prop: string) {
    if (realPosthog) {
      return (realPosthog as unknown as Record<string, unknown>)[prop];
    }
    if (initialized && !loadFailed && QUEUED_METHODS.has(prop)) {
      return (...args: unknown[]) => {
        if (realPosthog) {
          return (realPosthog as unknown as Record<string, (...a: unknown[]) => unknown>)[prop](...args);
        }
        if (pending.length >= MAX_QUEUED_CALLS) pending.shift();
        pending.push({ method: prop, args });
      };
    }
    // Return a no-op function for method calls, undefined for property access
    return () => {};
  },
});

/**
 * Initialise PostHog in the browser. No-ops cleanly when the project key is
 * unset — local/mock builds, or before `NEXT_PUBLIC_POSTHOG_KEY` lands in Vercel.
 * Mirrors the repo's Stripe/Supabase "unset → no throw" convention so analytics
 * is purely additive: nothing phones home until the key exists.
 *
 * LAZY LOAD (2026-07-21): posthog-js (217KB) is dynamically imported here so
 * it's NOT in the initial JS bundle. The proxy above no-ops until this resolves.
 */
export async function initPostHog() {
  // Fall back to Vercel PostHog integration env vars if the standard names are unset.
  // The integration creates vars like NEXT_PUBLIC_sigrank_POSTHOG_PROJECT_TOKEN.
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY
    || process.env.NEXT_PUBLIC_sigrank_POSTHOG_PROJECT_TOKEN;
  if (!key || typeof window === "undefined" || initialized) return;
  initialized = true;
  let mod: typeof import("posthog-js");
  try {
    mod = await import("posthog-js");
  } catch {
    loadFailed = true; // chunk failed to load (offline, blocker): stop queuing for good
    pending = []; // and drop what was queued, never retain
    return;
  }
  const ph = mod.default;
  ph.init(key, {
    // Talk to our own origin (/ingest) — the next.config.ts reverse proxy forwards
    // to PostHog cloud. Keeps analytics alive past ad-blockers + no third-party domain.
    api_host: "/ingest",
    ui_host: process.env.NEXT_PUBLIC_POSTHOG_HOST
      ?? process.env.NEXT_PUBLIC_sigrank_POSTHOG_HOST
      ?? "https://us.i.posthog.com",
    capture_pageview: false, // SPA pageviews are sent manually in PostHogProvider
    capture_pageleave: true,
    persistence: "localStorage+cookie",
    // Web vitals: the client-side `capture_performance: false` is overridden by
    // the PostHog project setting `autocapture_web_vitals_opt_in: true` (set in
    // the PostHog dashboard). The server-side setting wins, so $web_vitals
    // events ARE collected — this is intentional, the data feeds our CWV
    // monitoring. Keep both settings in sync if you change one.
    capture_performance: false,
    // Error tracking — capture unhandled client-side exceptions as $exception events.
    // PostHog's Error Tracking UI groups them into issues for triage.
    capture_exceptions: true,
    // Privacy is the moat ("we don't read your content"). Even if session replay is
    // enabled in the PostHog project, mask ALL input + textarea values and all text by
    // config — so pasted ccusage token data is never recorded. Belt-and-suspenders with
    // the ph-no-capture class on the paste textarea (components/submit/PasteForm.tsx). (salvaged from PR #16)
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: "*",
    },
  });
  // Publish the instance only after init, then replay anything captured while loading.
  realPosthog = ph;
  flushPending(ph);
}

export { posthog };
