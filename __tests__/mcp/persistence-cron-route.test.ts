// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const io = vi.hoisted(() => ({
  fetchPostHogCounts: vi.fn(),
  countSupabaseRows: vi.fn(),
  loadState: vi.fn(),
  saveState: vi.fn(async (..._a: unknown[]) => true),
  recentRetentionCap: vi.fn(async () => null),
  deliverAlert: vi.fn(async (_m: { kind: string; idempotencyKey: string }) => ({ email: true, posthogMirrored: true })),
}));
vi.mock("@/lib/exchange/mcp-persistence-io", async () => {
  const actual = await vi.importActual<typeof import("@/lib/exchange/mcp-persistence-io")>("@/lib/exchange/mcp-persistence-io");
  return { ...actual, ...io, getDb: () => ({}) };
});

import { GET } from "@/app/api/cron/mcp-persistence-check/route";

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 5, 15, 17); // a Saturday afternoon, 15:17 UTC
const req = (auth?: string) => new Request("http://x/api/cron/mcp-persistence-check", { headers: auth ? { authorization: auth } : {} });
const closed = { open: false, incidentKey: null, openedAtMs: null, lastAlertAtMs: null };

/** PostHog counts as a function of the hour index (ms / 1h); only get() is used by the route. */
function phFn(calls: (hr: number) => number, failures: (hr: number) => number = () => 0) {
  const view = (f: (hr: number) => number) => ({ get: (k: string) => f(Math.floor(Number(k.split(":")[1]) / H)) });
  return { calls: view(calls), failures: view(failures) };
}
/** Realistic non-probe volume: ~6/h by day, none 00:00-05:59 UTC. */
const day6 = (hr: number) => ((hr % 24) >= 6 ? 6 : 0);
const supaFn = (f: (hr: number) => number | null) =>
  io.countSupabaseRows.mockImplementation(async (_db: unknown, _s: string, startMs: number) => f(Math.floor(startMs / H)));

describe("cron route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    process.env.CRON_SECRET = "s3cret";
    io.loadState.mockResolvedValue(closed);
    io.saveState.mockResolvedValue(true);
    io.deliverAlert.mockResolvedValue({ email: true, posthogMirrored: true });
    io.recentRetentionCap.mockResolvedValue(null);
  });
  afterEach(() => vi.useRealTimers());

  it("rejects missing/incorrect auth and unset secret", async () => {
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer nope"))).status).toBe(401);
    delete process.env.CRON_SECRET;
    const res = await GET(req("Bearer s3cret"));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/CRON_SECRET|env/i);
  });

  it("incident replay at REAL volume (6/h, zero-traffic nights): supabase 0 for the last 6h -> alert, email delivered, state opened", async () => {
    const onset = Math.floor(NOW / H) - 8; // supabase stopped 8h ago; windows end >= 2h before now
    io.fetchPostHogCounts.mockResolvedValue(phFn(day6));
    supaFn((hr) => (hr < onset ? day6(hr) : 0));
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.servers.sigrank.action).toBe("alert");
    expect(body.servers.sigrank.delivered).toEqual({ email: true, posthogMirrored: true });
    expect(io.deliverAlert).toHaveBeenCalledTimes(2);
    const call = io.deliverAlert.mock.calls[0][0];
    expect(call.kind).toBe("alert");
    expect(call.idempotencyKey).toMatch(/^mcp-persist-alert-sigrank:\d+$/); // incident-scoped
    expect(io.saveState).toHaveBeenCalledTimes(2);
    expect(io.saveState.mock.calls[0][2]).toMatchObject({ open: true });
    expect(body.ok).toBe(true);
  });

  it("alert is NOT counted as delivered when only the PostHog mirror worked: state stays closed, 502, next run retries", async () => {
    const onset = Math.floor(NOW / H) - 8;
    io.fetchPostHogCounts.mockResolvedValue(phFn(day6));
    supaFn((hr) => (hr < onset ? day6(hr) : 0));
    io.deliverAlert.mockResolvedValue({ email: false, posthogMirrored: true }); // Resend down / key unset
    const res = await GET(req("Bearer s3cret"));
    const body = await res.json();
    expect(res.status).toBe(502);
    expect(body.ok).toBe(false);
    expect(io.saveState).not.toHaveBeenCalled();
    // Next run: state is still closed, so it alerts (and tries to deliver) again.
    io.deliverAlert.mockClear();
    io.deliverAlert.mockResolvedValue({ email: true, posthogMirrored: true });
    const body2 = await (await GET(req("Bearer s3cret"))).json();
    expect(body2.servers.sigrank.action).toBe("alert");
    expect(io.deliverAlert).toHaveBeenCalled();
    expect(io.saveState).toHaveBeenCalled();
  });

  it("recovery email failure leaves the incident open (retry next run)", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phFn(() => 6));
    supaFn(() => 6);
    io.loadState.mockResolvedValue({ open: true, incidentKey: "sigrank:9", openedAtMs: NOW - 40 * H, lastAlertAtMs: NOW - 40 * H });
    io.deliverAlert.mockResolvedValue({ email: false, posthogMirrored: true });
    const res = await GET(req("Bearer s3cret"));
    expect(res.status).toBe(502);
    expect(io.saveState).not.toHaveBeenCalled();
  });

  it("legitimate inactivity (posthog and supabase both near zero): no alert, nothing delivered", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phFn(() => 1));
    supaFn(() => 0);
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.servers.sigrank.action).toBe("none");
    expect(io.deliverAlert).not.toHaveBeenCalled();
  });

  it("healthy low-volume traffic with a zero-traffic night: no alert", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phFn(day6));
    supaFn(day6);
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.servers.sigrank.action).toBe("none");
    expect(body.servers["contribution-exchange"].action).toBe("none");
  });

  it("supabase unreachable and state unavailable still alerts (fail open), without mirroring", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phFn(() => 20));
    supaFn(() => null);
    io.loadState.mockResolvedValue("unavailable");
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.servers.sigrank.action).toBe("alert");
    expect(body.servers.sigrank.stateAvailable).toBe(false);
    expect(body.degraded).toContain("incident_state_unavailable");
    expect(io.deliverAlert.mock.calls.find((c) => c[0].kind === "alert")![0]).toMatchObject({ mirror: false });
  });

  it("open incident is not re-alerted inside the reminder interval", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phFn(() => 60));
    supaFn(() => 0);
    io.loadState.mockResolvedValue({ open: true, incidentKey: "k", openedAtMs: NOW - 3 * H, lastAlertAtMs: NOW - 3 * H });
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.servers.sigrank.action).toBe("none");
    expect(io.deliverAlert).not.toHaveBeenCalled();
  });

  it("a still-bad incident re-notifies after the reminder interval, keeping its incident id", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phFn(() => 60));
    supaFn(() => 0);
    io.loadState.mockResolvedValue({ open: true, incidentKey: "sigrank:5", openedAtMs: NOW - 60 * H, lastAlertAtMs: NOW - 25 * H });
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.servers.sigrank.reason).toBe("incident_renotify");
    expect(io.saveState.mock.calls[0][2]).toMatchObject({ open: true, incidentKey: "sigrank:5", openedAtMs: NOW - 60 * H });
  });

  it("no PostHog reader -> response says degraded and a daily 'monitor degraded' email is sent", async () => {
    io.fetchPostHogCounts.mockResolvedValue(null);
    supaFn(() => 0);
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.posthogReader).toBe(false);
    expect(body.degraded).toContain("posthog_reader_unavailable");
    expect(body.servers.sigrank.action).toBe("none"); // zero with no baseline never alerts
    const notice = io.deliverAlert.mock.calls.map((c) => c[0]).find((m) => m.kind === "degraded")!;
    expect(notice.idempotencyKey).toBe("mcp-persist-degraded-2026-12-05"); // one per UTC day
    expect(body.ok).toBe(true);
  });

  it("reports a baseline-only drop as unverified, without opening a persistence incident", async () => {
    const currentHour = Math.floor(NOW / H);
    io.fetchPostHogCounts.mockResolvedValue(null);
    supaFn((hr) => (hr < currentHour - 30 ? 80 : 6));

    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.servers["contribution-exchange"]).toMatchObject({
      action: "none", reason: "unverified_baseline_drop", stateSaved: null,
    });
    expect(io.saveState).not.toHaveBeenCalled();
    expect(io.deliverAlert).toHaveBeenCalledTimes(1);
    expect(io.deliverAlert.mock.calls[0][0]).toMatchObject({
      kind: "degraded",
      text: expect.stringContaining("Unverified baseline drop: contribution-exchange:"),
    });
    expect(io.deliverAlert.mock.calls[0][0]).not.toMatchObject({
      text: expect.stringContaining("incident_state_unavailable"),
    });
  });

  it("does not close an existing incident on stale windows while PostHog is unreadable", async () => {
    vi.stubEnv("MCP_PERSIST_STALE_CLOSE_WINDOWS", "1");
    try {
      io.fetchPostHogCounts.mockResolvedValue(null);
      supaFn(() => 0);
      io.loadState.mockResolvedValue({ open: true, incidentKey: "sigrank:5", openedAtMs: NOW - 48 * H, lastAlertAtMs: NOW - 48 * H });
      const body = await (await GET(req("Bearer s3cret"))).json();
      expect(body.servers.sigrank).toMatchObject({ action: "none", reason: "recovery_unverified" });
      expect(io.saveState).not.toHaveBeenCalled();
      expect(io.deliverAlert.mock.calls.every(([msg]) => msg.kind === "degraded")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reports payload-free operational health only for authenticated runs", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      io.fetchPostHogCounts.mockResolvedValue(phFn(day6));
      supaFn(day6);
      await GET(req());
      expect(log).not.toHaveBeenCalled();
      await GET(req("Bearer s3cret"));
      expect(log).toHaveBeenCalledTimes(1);
      const [label, value] = log.mock.calls[0];
      expect(label).toBe("[mcp-persistence-check] health");
      expect(JSON.parse(String(value))).toMatchObject({
        ok: true,
        posthogReader: true,
        supabaseConfigured: true,
        degraded: [],
        servers: {
          sigrank: { unavailableHours: 0, stateAvailable: true, action: "none" },
          "contribution-exchange": { unavailableHours: 0, stateAvailable: true, action: "none" },
        },
      });
      expect(String(value)).not.toMatch(/s3cret|Bearer|incidentKey|request_id/i);
    } finally {
      log.mockRestore();
    }
  });

  it("healthy monitor sends no degraded notice", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phFn(day6));
    supaFn(day6);
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.degraded).toEqual([]);
    expect(io.deliverAlert.mock.calls.some((c) => c[0].kind === "degraded")).toBe(false);
  });

  it("reports a retention run whose row ceiling fired", async () => {
    io.fetchPostHogCounts.mockResolvedValue(phFn(day6));
    supaFn(day6);
    io.recentRetentionCap.mockResolvedValue({ id: 7, ranAt: "2026-12-05T03:41:00Z", deletedByCap: 1234 } as never);
    const body = await (await GET(req("Bearer s3cret"))).json();
    expect(body.retentionCap).toMatchObject({ id: 7, deletedByCap: 1234 });
    expect(io.deliverAlert.mock.calls.map((c) => c[0].idempotencyKey)).toContain("mcp-retention-cap-7");
  });
});
