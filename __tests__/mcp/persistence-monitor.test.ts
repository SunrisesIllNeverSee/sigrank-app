// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  DEFAULT_CONFIG as C,
  decide,
  evaluateWindow,
  rollup,
  requiredHours,
  windowBounds,
  configFromEnv,
  type Decision,
  type IncidentState,
  type WindowSample,
} from "@/lib/exchange/mcp-persistence-monitor";

const H = 3_600_000;
const closed: IncidentState = { open: false, incidentKey: null, openedAtMs: null, lastAlertAtMs: null };
const mk = (i: number, p: number | null, s: number | null, f: number | null = 0, baseline?: number | null): WindowSample => ({
  startMs: i * H, endMs: (i + 1) * H, posthog: p, supabase: s, insertFailures: f, baseline,
});
const N = requiredHours();
/** Hourly series of n samples built from per-hour functions. */
const series = (n: number, ph: (i: number) => number | null, su: (i: number) => number | null, f: (i: number) => number | null = () => 0) =>
  Array.from({ length: n }, (_, i) => mk(i, ph(i), su(i), f(i)));
const run = (windows: WindowSample[], state: IncidentState | "unavailable" = closed, nowMs = 1000 * H, config = C) =>
  decide({ serverId: "sigrank", windows, state, nowMs, config });

describe("evaluateWindow (single aggregated window)", () => {
  it("healthy: supabase tracks posthog", () => expect(evaluateWindow(mk(0, 1500, 1480)).status).toBe("ok"));
  it("zero supabase alone is not an alert when posthog is quiet (inactivity)", () => {
    expect(evaluateWindow(mk(0, 2, 0)).status).toBe("inactive");
    expect(evaluateWindow(mk(0, 0, 0)).status).toBe("inactive");
  });
  it("posthog normal and supabase zero is bad", () => {
    expect(evaluateWindow(mk(0, 1500, 0))).toEqual({ status: "bad", evidence: ["posthog_divergence"] });
  });
  it("partial persistence below threshold is bad, above is ok", () => {
    expect(evaluateWindow(mk(0, 1000, 400)).status).toBe("bad");
    expect(evaluateWindow(mk(0, 1000, 600)).status).toBe("ok");
  });
  it("posthog lag (undercounted posthog) does not look like divergence", () => {
    expect(evaluateWindow(mk(0, 200, 1500)).status).toBe("ok");
  });
  it("explicit insert failures are evidence even with a quiet posthog", () => {
    expect(evaluateWindow(mk(0, 0, 0, 40)).evidence).toContain("insert_failures");
  });
  it("a few transient failures at high volume are not an incident", () => {
    expect(evaluateWindow(mk(0, 1500, 1495, 5)).status).toBe("ok");
  });
  it("supabase unreachable alerts only with evidenced activity", () => {
    expect(evaluateWindow(mk(0, 900, null))).toEqual({ status: "bad", evidence: ["supabase_unreachable"] });
    expect(evaluateWindow(mk(0, 3, null)).status).toBe("unknown");
    expect(evaluateWindow(mk(0, null, null)).status).toBe("unknown");
  });
  it("degraded mode (no posthog): only a drop below a real baseline counts", () => {
    expect(evaluateWindow(mk(0, null, 0, null, 1500)).evidence).toEqual(["baseline_drop"]);
    expect(evaluateWindow(mk(0, null, 0, null, 3)).status).toBe("inactive");
    expect(evaluateWindow(mk(0, null, 0, null, null)).status).toBe("inactive");
    expect(evaluateWindow(mk(0, null, 1400, null, 1500)).status).toBe("ok");
  });
});

describe("rollup", () => {
  it("sums overlapping windows, one per ending hour", () => {
    const r = rollup(series(8, () => 6, () => 5), 6);
    expect(r).toHaveLength(3);
    expect(r[0]).toMatchObject({ posthog: 36, supabase: 30, insertFailures: 0 });
  });
  it("one unreadable supabase hour is ignored (not divergence); two make the window unreachable", () => {
    const one = rollup(series(6, () => 6, (i) => (i === 2 ? null : 6)), 6)[0];
    expect(one).toMatchObject({ posthog: 30, supabase: 30 }); // compared only over known hours
    const two = rollup(series(6, () => 6, (i) => (i < 2 ? null : 6)), 6)[0];
    expect(two.supabase).toBeNull();
    expect(two.posthog).toBe(36);
  });
  it("posthog null stays null", () => expect(rollup(series(6, () => null, () => 4), 6)[0].posthog).toBeNull());
});

describe("realistic low volume (non-probe ~6/hour/server, zero-traffic nights)", () => {
  // Daily shape in UTC hours: nights 0-5 have no non-probe traffic at all, days ~6/h.
  const day = (hourIdx: number) => ((hourIdx % 24) >= 6 ? 6 : 0);
  /** Cron runs hourly at :17. First run (hours after onset) that alerts, or null. */
  function firstAlertHours(onsetHour: number, supabaseAfter: (i: number) => number, extra?: Partial<Record<"failures", (i: number) => number>>): number | null {
    for (let run_ = 0; run_ < 48; run_++) {
      const nowMs = (onsetHour + run_) * H + 17 * 60_000;
      const bounds = windowBounds(nowMs, N, C);
      const w = bounds.map((b) => {
        const i = b.startMs / H;
        return mk(i, day(i), i < onsetHour ? day(i) : supabaseAfter(i), extra?.failures ? extra.failures(i) : 0);
      });
      const d = decide({ serverId: "sigrank", windows: w, state: closed, nowMs, config: C });
      if (d.action === "alert") return run_ + (17 / 60);
    }
    return null;
  }

  it("Nov 12-16 replay at 6/hour: Supabase goes to 0 while PostHog is complete, alert within 12h", () => {
    // onset at 10:00 UTC on day 3 (busy hours).
    const hrs = firstAlertHours(2 * 24 + 10, () => 0);
    expect(hrs).not.toBeNull();
    expect(hrs!).toBeLessThanOrEqual(12);
  });

  it("same pattern at 4/hour (Exchange-like) still alerts within 12h via the rolling windows", () => {
    const day4 = (hourIdx: number) => ((hourIdx % 24) >= 6 ? 4 : 0);
    let found: number | null = null;
    const onset = 2 * 24 + 9;
    for (let r = 0; r < 48 && found === null; r++) {
      const nowMs = (onset + r) * H + 17 * 60_000;
      const w = windowBounds(nowMs, N, C).map((b) => mk(b.startMs / H, day4(b.startMs / H), b.startMs / H < onset ? day4(b.startMs / H) : 0));
      if (decide({ serverId: "contribution-exchange", windows: w, state: closed, nowMs, config: C }).action === "alert") found = r;
    }
    expect(found).not.toBeNull();
    expect(found!).toBeLessThanOrEqual(12);
  });

  it("insert failures at low volume are evidence even when posthog is thin", () => {
    // Supabase stops, 1 failure event/hour sampled... 5+ in a 6h window needs >= 1/h over the window
    const hrs = firstAlertHours(2 * 24 + 10, () => 0, { failures: (i) => (i >= 2 * 24 + 10 ? 2 : 0) });
    expect(hrs).not.toBeNull();
    expect(hrs!).toBeLessThanOrEqual(12);
  });

  it("healthy low-volume days with zero-traffic nights never alert, for 4 days", () => {
    for (let r = 0; r < 96; r++) {
      const nowMs = (100 + r) * H + 17 * 60_000;
      const w = windowBounds(nowMs, N, C).map((b) => mk(b.startMs / H, day(b.startMs / H), day(b.startMs / H)));
      expect(decide({ serverId: "sigrank", windows: w, state: closed, nowMs, config: C }).action).toBe("none");
    }
  });

  it("a fully idle server (posthog 0 for 36h, supabase 0) does not alert", () => {
    expect(run(series(N, () => 0, () => 0)).action).toBe("none");
  });

  it("slightly under the floor (3/h both sides, supabase 0) is covered by the 24h scale, not by the 6h scale", () => {
    // 3/h: 18 per 6h (< 20) so the short scale is blind; 72 per 24h (>= 40) so the long scale sees it.
    const w = series(N, () => 3, (i) => (i < N - 28 ? 3 : 0));
    const d = run(w);
    expect(d.action).toBe("alert");
  });

  it("at the same 3/h, healthy persistence never alerts", () => {
    expect(run(series(N, () => 3, () => 3)).action).toBe("none");
  });
});

describe("replay of the 2026-11-12..16 incident at the old high volume (~1,500/h)", () => {
  const s = (n: number) => series(n, () => 1500, (i) => (i < n - 10 ? 1450 : 0));
  it("alerts once the rolling windows are mostly post-incident, and not before", () => {
    expect(run(series(N, () => 1500, () => 1450)).action).toBe("none");
    expect(run(s(N)).action).toBe("alert");
    const d = run(s(N));
    if (d.action === "alert") expect(d.evidence).toEqual(["posthog_divergence"]);
  });

  it("does not re-alert the same open incident within the reminder interval", () => {
    const open: IncidentState = { open: true, incidentKey: "sigrank:1", openedAtMs: 1000 * H - 3 * H, lastAlertAtMs: 1000 * H - 3 * H };
    const d = run(series(N, () => 1500, () => 0), open);
    expect(d.action).toBe("none");
    expect(d.reason).toBe("incident_already_open");
  });

  it("re-notifies a still-bad incident once per renotify interval, with a distinct key each time", () => {
    const base = 1000 * H;
    const mkOpen = (lastAgo: number): IncidentState => ({ open: true, incidentKey: "sigrank:77", openedAtMs: base - 50 * H, lastAlertAtMs: base - lastAgo * H });
    const w = series(N, () => 1500, () => 0);
    const d1 = run(w, mkOpen(25));
    const d2 = decide({ serverId: "sigrank", windows: w, state: mkOpen(25), nowMs: base + 24 * H, config: C });
    expect(d1.action).toBe("alert");
    expect(d1.reason).toBe("incident_renotify");
    if (d1.action !== "alert" || d2.action !== "alert") throw new Error("expected alerts");
    expect(d1.incidentKey).toBe("sigrank:77");
    expect(d1.alertKey).not.toBe(d2.alertKey);
    expect(run(w, mkOpen(23)).action).toBe("none");
  });

  it("sends a recovery notice after 2 healthy short windows, not 1", () => {
    const open: IncidentState = { open: true, incidentKey: "sigrank:1", openedAtMs: 999 * H, lastAlertAtMs: 999 * H };
    // Recovery must clear BOTH scales: the 24h window still holds the outage, so it takes ~13 healthy hours at 1,500/h.
    const healthy = (k: number) => series(N, () => 1500, (i) => (i < N - k ? 0 : 1500));
    expect(run(healthy(1), open).action).toBe("none");
    expect(run(healthy(7), open).action).toBe("none"); // short scale ok, long scale still bad
    const r = run(healthy(13), open);
    expect(r.action).toBe("recover");
    if (r.action === "recover") expect(r.alertKey).toBe("mcp-persist-recover-sigrank:1");
  });

  it("an alert after recovery opens a NEW incident with a new key", () => {
    const a = run(series(N, () => 1500, () => 0));
    const b = decide({ serverId: "sigrank", windows: series(N, () => 1500, () => 0).map((w) => ({ ...w, startMs: w.startMs + 500 * H, endMs: w.endMs + 500 * H })), state: closed, nowMs: 1600 * H, config: C });
    if (a.action !== "alert" || b.action !== "alert") throw new Error("expected alerts");
    expect(a.alertKey).not.toBe(b.alertKey);
    expect(a.alertKey).toContain(a.incidentKey);
  });
});

describe("incident stuck open by inactivity", () => {
  it("closes as stale after a full day with no evidence, even though recovery was never confirmed", () => {
    const open: IncidentState = { open: true, incidentKey: "sigrank:1", openedAtMs: 999 * H, lastAlertAtMs: 999 * H };
    const d = run(series(N, () => 0, () => 0), open);
    expect(d.action).toBe("recover");
    expect(d.reason).toBe("no_evidence_stale");
  });
  it("does not close early on inactivity", () => {
    const open: IncidentState = { open: true, incidentKey: "sigrank:1", openedAtMs: 999 * H, lastAlertAtMs: 999 * H };
    // Bad (posthog busy, supabase 0) until 10h ago, then idle: fewer than 24 non-bad short windows, and the 6h windows right after are idle (inactive), never ok.
    const w = series(N, (i) => (i < N - 10 ? 600 : 0), () => 0);
    expect(run(w, open).action).toBe("none");
  });
});

describe("scanner filter, window bounds", () => {
  it("equal comparable populations never diverge (scanner rows excluded on the supabase side)", () => {
    expect(evaluateWindow(mk(0, 200, 200)).status).toBe("ok");
  });
  it("hourly samples end at least lagMinutes before now and are complete hours", () => {
    const now = Date.UTC(2026, 10, 14, 10, 17);
    const b = windowBounds(now, 3);
    expect(b).toHaveLength(3);
    for (const w of b) {
      expect(w.endMs % H).toBe(0);
      expect(w.endMs).toBeLessThanOrEqual(now - C.lagMinutes * 60_000);
      expect(w.endMs - w.startMs).toBe(H);
    }
    expect(b[2].endMs).toBe(Date.UTC(2026, 10, 14, 8, 0));
    expect(b[1].endMs).toBe(b[2].startMs);
  });
  it("requiredHours covers the long window plus the longest streak and the stale-close run", () => {
    expect(requiredHours()).toBeGreaterThanOrEqual(C.longHours + C.baselineConsecutiveWindows);
    expect(requiredHours()).toBeGreaterThanOrEqual(C.shortHours + C.staleCloseWindows);
  });
});

describe("fail-open and fallback dedup when state/supabase is unavailable", () => {
  const down = () => series(N, () => 20, () => null);
  it("alerts when supabase is unreachable (>= unreachableHours) but posthog shows activity", () => {
    const d = run(down(), "unavailable");
    expect(d.action).toBe("alert");
    if (d.action === "alert") expect(d.reason).toBe("state_unavailable_fallback_dedup");
  });
  it("a single failed supabase query does not alert", () => {
    expect(run(series(N, () => 20, (i) => (i === N - 3 ? null : 20))).action).toBe("none");
  });
  it("alert key is incident-scoped: stable within the fallback bucket, new after it", () => {
    const a = run(down(), "unavailable", 100 * H);
    const b = run(down(), "unavailable", 101 * H);
    const c = run(down(), "unavailable", (100 + C.fallbackDedupHours + 1) * H);
    if (a.action !== "alert" || b.action !== "alert" || c.action !== "alert") throw new Error("expected alerts");
    expect(a.alertKey).toBe(b.alertKey);
    expect(c.alertKey).not.toBe(a.alertKey);
    expect(a.alertKey).toContain(a.incidentKey);
  });
  it("without state, no recovery is emitted", () => {
    expect(run(series(N, () => 1500, () => 1500), "unavailable").action).toBe("none");
  });
});

describe("degraded mode (no PostHog reader) needs a longer streak", () => {
  it("baseline drop alerts only after the longer streak", () => {
    const base = (n: number, bad: number): Decision =>
      run(Array.from({ length: n }, (_, i) => mk(i, null, i < n - bad ? 100 : 0, null, 100)));
    expect(base(N, 3).action).toBe("none"); // short windows still mostly healthy
    expect(base(N, 12).action).toBe("alert");
  });
});

describe("configFromEnv", () => {
  it("applies overrides and falls back on junk", () => {
    const c = configFromEnv({ MCP_PERSIST_MIN_VOLUME: "10", MCP_PERSIST_DIVERGENCE_PCT: "80", MCP_PERSIST_CONSECUTIVE_WINDOWS: "x", MCP_PERSIST_SHORT_HOURS: "4" });
    expect(c.minVolume).toBe(10);
    expect(c.divergencePct).toBe(80);
    expect(c.shortHours).toBe(4);
    expect(c.consecutiveWindows).toBe(C.consecutiveWindows);
  });
  it("custom thresholds change decisions", () => {
    // Only the last 5 hours are bad: 2 bad rolling windows. Default (2) alerts, 3 does not.
    const w = series(N, () => 1500, (i) => (i < N - 5 ? 1500 : 0));
    expect(run(w).action).toBe("alert");
    // With 3 required, the severe rule does not fire; the sustained-partial-loss tier still warns (never silent).
    const d = run(w, closed, 1000 * H, configFromEnv({ MCP_PERSIST_CONSECUTIVE_WINDOWS: "3" }));
    expect(d.action).toBe("alert");
    if (d.action === "alert") expect(d.severity).toBe("warning");
    expect(run(w, closed, 1000 * H, configFromEnv({ MCP_PERSIST_CONSECUTIVE_WINDOWS: "3", MCP_PERSIST_WARN_CONSECUTIVE_WINDOWS: "6" })).action).toBe("none");
  });
});

describe("two-tier thresholds (correction item 3)", () => {
  // Real Nov-Dec 2026 volume: ~6 comparable events/hour per server.
  const low = (i: number) => (i % 24 < 6 ? 2 : 7); // quieter nights
  it("observed healthy noise (0 missing) never warns or alerts", () => {
    expect(run(series(N, low, low)).action).toBe("none");
  });
  it("a sporadic single missing event never warns (warnMinMissing + tail guard)", () => {
    expect(run(series(N, low, (i) => (i === N - 3 ? low(i) - 1 : low(i)))).action).toBe("none");
  });
  it("sustained ~8% partial loss at real volume (the Nov 12/16 shape, never < 50%) raises a WARNING, not severe", () => {
    // every 12th event lost, continuously
    const su = (i: number) => (i % 2 === 0 ? low(i) - 1 : low(i));
    const d = run(series(N, low, su));
    expect(d.action).toBe("alert");
    if (d.action === "alert") {
      expect(d.severity).toBe("warning");
      expect(d.evidence).toEqual(["partial_loss"]);
      expect(d.alertKey).toMatch(/-warn$/);
    }
  });
  it("an open WARNING escalates to a severe alert as soon as the severe rule fires, regardless of the reminder interval", () => {
    const open: IncidentState = { open: true, incidentKey: "sigrank:5", openedAtMs: 999 * H, lastAlertAtMs: 999 * H, severity: "warning" };
    const d = run(series(N, () => 60, (i) => (i < N - 8 ? 60 : 0)), open);
    expect(d.action).toBe("alert");
    if (d.action === "alert") {
      expect(d.severity).toBe("severe");
      expect(d.reason).toBe("incident_escalated");
      expect(d.alertKey).toBe("mcp-persist-alert-sigrank:5-severe");
    }
  });
  it("an open SEVERE incident that eased to partial loss is not downgraded and not re-alerted early", () => {
    const open: IncidentState = { open: true, incidentKey: "sigrank:5", openedAtMs: 999 * H, lastAlertAtMs: 999 * H, severity: "severe" };
    const su = (i: number) => (i % 2 === 0 ? low(i) - 1 : low(i));
    expect(run(series(N, low, su), open).action).toBe("none");
  });
  it("loss that has stopped leaves 24h residue but neither warns nor blocks recovery", () => {
    const open: IncidentState = { open: true, incidentKey: "sigrank:1", openedAtMs: 999 * H, lastAlertAtMs: 999 * H, severity: "severe" };
    const d = run(series(N, () => 60, (i) => (i < N - 14 && i > N - 20 ? 0 : 60)), open);
    expect(d.action).toBe("recover");
    expect(run(series(N, () => 60, (i) => (i < N - 14 && i > N - 20 ? 0 : 60))).action).toBe("none");
  });
  it("inactivity safeguard holds for the warning tier: quiet servers (below the 24h floor) never warn", () => {
    expect(run(series(N, () => 1, () => 0)).action).toBe("none");
  });
  it("ingestion-lag safeguard unchanged: windows end >= lagMinutes before now", () => {
    const b = windowBounds(10 * H + 30 * 60_000, 3);
    expect(b[2].endMs).toBeLessThanOrEqual(10 * H + 30 * 60_000 - C.lagMinutes * 60_000);
  });
});
