// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  DEFAULT_CONFIG as C,
  decide,
  evaluateWindow,
  windowBounds,
  configFromEnv,
  type IncidentState,
  type WindowSample,
} from "@/lib/exchange/mcp-persistence-monitor";

const H = 3_600_000;
const closed: IncidentState = { open: false, incidentKey: null, openedAtMs: null, lastAlertAtMs: null };
const mk = (i: number, p: number | null, s: number | null, f: number | null = 0, baseline?: number | null): WindowSample => ({
  startMs: i * H, endMs: (i + 1) * H, posthog: p, supabase: s, insertFailures: f, baseline,
});
const run = (windows: WindowSample[], state: IncidentState | "unavailable" = closed, nowMs = 100 * H) =>
  decide({ serverId: "sigrank", windows, state, nowMs });

describe("evaluateWindow", () => {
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

describe("replay of the 2026-11-12..16 incident", () => {
  // Normal ~1,500/hr in PostHog; Supabase wrote nothing from window 10 onward.
  const series = (n: number) => Array.from({ length: n }, (_, i) => mk(i, 1500, i < 10 ? 1450 : 0));

  it("alerts within 2 consecutive bad windows", () => {
    expect(run(series(10)).action).toBe("none");
    expect(run(series(11)).action).toBe("none"); // one bad window: below threshold
    const d = run(series(12));
    expect(d.action).toBe("alert");
    if (d.action === "alert") {
      expect(d.evidence).toEqual(["posthog_divergence"]);
      expect(d.badWindows).toBe(2);
    }
  });

  it("does not re-alert the same open incident across the multi-day outage", () => {
    const open: IncidentState = { open: true, incidentKey: "sigrank:1", openedAtMs: 0, lastAlertAtMs: 0 };
    for (const n of [12, 30, 72]) expect(run(series(n), open).action).toBe("none");
    expect(run(series(72), open).reason).toBe("incident_already_open");
  });

  it("sends a recovery notice after 2 healthy windows, not 1", () => {
    const open: IncidentState = { open: true, incidentKey: "sigrank:1", openedAtMs: 0, lastAlertAtMs: 0 };
    const w = [...series(12), mk(12, 1500, 1500)];
    expect(run(w, open).action).toBe("none");
    const r = run([...w, mk(13, 1500, 1480)], open);
    expect(r.action).toBe("recover");
  });

  it("an alert after recovery opens a new incident", () => {
    const w = [...series(12), mk(12, 1500, 1500), mk(13, 1500, 1500), mk(14, 1500, 0), mk(15, 1500, 0)];
    expect(run(w, closed).action).toBe("alert");
  });
});

describe("legitimate inactivity", () => {
  it("both sides near zero for many windows: no alert", () => {
    const w = Array.from({ length: 6 }, (_, i) => mk(i, 1, 0));
    expect(run(w).action).toBe("none");
  });
  it("inactive windows do not reset a streak but do not create one", () => {
    expect(run([mk(0, 1500, 0), mk(1, 0, 0), mk(2, 1500, 0)]).action).toBe("alert");
    expect(run([mk(0, 0, 0), mk(1, 0, 0), mk(2, 1500, 0)]).action).toBe("none");
  });
  it("closes an open incident only on real ok windows, not on inactivity", () => {
    const open: IncidentState = { open: true, incidentKey: "k", openedAtMs: 0, lastAlertAtMs: 0 };
    expect(run([mk(0, 0, 0), mk(1, 0, 0), mk(2, 0, 0)], open).action).toBe("none");
  });
});

describe("scanner filter and ingestion lag", () => {
  it("equal comparable populations never diverge (scanner rows excluded on the supabase side)", () => {
    // 1,900 raw rows/hr of which 1,700 are probe initialize/tools_list: comparable = 200 on both sides.
    expect(evaluateWindow(mk(0, 200, 200)).status).toBe("ok");
  });
  it("a count that included scanner noise would mask a real failure (documents why the filter matters)", () => {
    // If Supabase were compared unfiltered it would be 1700 >> posthog 200; with the filter it is 0.
    expect(evaluateWindow(mk(0, 200, 0)).status).toBe("bad");
  });
  it("windows end at least lagMinutes before now and are complete hours", () => {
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
});

describe("fail-open and fallback dedup when state/supabase is unavailable", () => {
  const bad = [mk(0, 1500, null), mk(1, 1500, null)];
  it("alerts when supabase is unreachable but posthog shows activity", () => {
    const d = run(bad, "unavailable");
    expect(d.action).toBe("alert");
    if (d.action === "alert") expect(d.reason).toBe("state_unavailable_fallback_dedup");
  });
  it("alert key is deterministic within the fallback bucket and changes after it", () => {
    const a = run(bad, "unavailable", 100 * H);
    const b = run(bad, "unavailable", 101 * H);
    const c = run(bad, "unavailable", (100 + C.fallbackDedupHours + 1) * H);
    if (a.action !== "alert" || b.action !== "alert" || c.action !== "alert") throw new Error("expected alerts");
    expect(a.alertKey).toBe(b.alertKey);
    expect(c.alertKey).not.toBe(a.alertKey);
  });
  it("without state, no recovery is emitted", () => {
    expect(run([mk(0, 1500, 1500), mk(1, 1500, 1500)], "unavailable").action).toBe("none");
  });
});

describe("degraded mode (no PostHog key) needs a longer streak", () => {
  const dropped = (n: number) => Array.from({ length: n }, (_, i) => mk(i, null, 0, null, 1500));
  it("2 baseline-drop windows do not alert, 3 do", () => {
    expect(run(dropped(2)).action).toBe("none");
    expect(run(dropped(3)).action).toBe("alert");
  });
});

describe("configFromEnv", () => {
  it("applies overrides and falls back on junk", () => {
    const c = configFromEnv({ MCP_PERSIST_MIN_VOLUME: "10", MCP_PERSIST_DIVERGENCE_PCT: "80", MCP_PERSIST_CONSECUTIVE_WINDOWS: "x" });
    expect(c.minVolume).toBe(10);
    expect(c.divergencePct).toBe(80);
    expect(c.consecutiveWindows).toBe(C.consecutiveWindows);
  });
  it("custom thresholds change decisions", () => {
    const cfg = configFromEnv({ MCP_PERSIST_CONSECUTIVE_WINDOWS: "3" });
    const w = [mk(0, 1500, 0), mk(1, 1500, 0)];
    expect(decide({ serverId: "s", windows: w, state: closed, nowMs: 0, config: cfg }).action).toBe("none");
  });
});
