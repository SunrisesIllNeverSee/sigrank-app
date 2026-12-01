/**
 * app/api/cron/mcp-persistence-check/route.ts — hourly MCP persistence-integrity check.
 *
 * Compares Supabase exchange_mcp_calls with PostHog exchange_mcp_call events
 * (same population) over complete hourly windows ending >= 2h ago, and alerts
 * (Resend email + PostHog event) on evidenced divergence or insert failures.
 * Decision logic lives in lib/exchange/mcp-persistence-monitor.ts.
 *
 * Auth: Vercel Cron Authorization: Bearer <CRON_SECRET>, same as /api/cron/recompute.
 */

import { timingSafeEqual } from "node:crypto";
import {
  configFromEnv,
  decide,
  windowBounds,
  type WindowSample,
} from "@/lib/exchange/mcp-persistence-monitor";
import {
  MCP_SERVERS,
  countSupabaseRows,
  deliverAlert,
  fetchPostHogCounts,
  getDb,
  loadState,
  saveState,
  summarize,
} from "@/lib/exchange/mcp-persistence-io";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return Response.json({ ok: false, error: "CRON_SECRET is not set — cannot verify cron request" }, { status: 500 });
  }
  const expected = Buffer.from(`Bearer ${cronSecret}`);
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const cfg = configFromEnv(process.env);
  const nowMs = Date.now();
  // Evaluation windows: enough for the alert streak and for recovery, plus a few for baseline.
  const evalCount = Math.max(cfg.consecutiveWindows, cfg.baselineConsecutiveWindows, cfg.recoveryWindows) + 1;
  const baselineCount = 12;
  const bounds = windowBounds(nowMs, evalCount + baselineCount, cfg);
  const db = getDb();
  const ph = await fetchPostHogCounts(bounds[0].startMs, bounds[bounds.length - 1].endMs);

  const out: Record<string, unknown> = {};
  for (const serverId of MCP_SERVERS) {
    const supa = await Promise.all(bounds.map((b) => (db ? countSupabaseRows(db, serverId, b.startMs, b.endMs) : Promise.resolve(null))));
    const samples: WindowSample[] = bounds.map((b, i) => ({
      startMs: b.startMs,
      endMs: b.endMs,
      posthog: ph ? (ph.calls.get(`${serverId}:${b.startMs}`) ?? 0) : null,
      supabase: supa[i],
      insertFailures: ph ? (ph.failures.get(`${serverId}:${b.startMs}`) ?? 0) : null,
    }));
    // Degraded-mode baseline: median of earlier readable windows, ignoring the evaluated tail.
    const baselineWindows = samples.slice(0, baselineCount).map((s) => s.supabase).filter((n): n is number => n !== null);
    const baseline = median(baselineWindows);
    const windows = samples.slice(baselineCount).map((s) => ({ ...s, baseline }));

    const state = await loadState(db, serverId);
    const decision = decide({ serverId, windows, state, nowMs, config: cfg });
    const delivered: { email: boolean; posthog: boolean } | null =
      decision.action === "none" ? null : await sendFor(decision, serverId, windows, cfg.fallbackDedupHours, nowMs);

    if (decision.action === "alert" && delivered && (delivered.email || delivered.posthog)) {
      await saveState(db, serverId, { open: true, incidentKey: decision.incidentKey, openedAtMs: nowMs, lastAlertAtMs: nowMs });
    } else if (decision.action === "recover" && delivered && (delivered.email || delivered.posthog)) {
      await saveState(db, serverId, { open: false, incidentKey: null, openedAtMs: null, lastAlertAtMs: nowMs });
    }
    out[serverId] = { action: decision.action, reason: decision.reason, stateAvailable: state !== "unavailable", delivered, windows: windows.map(summarize) };
  }

  return Response.json({ ok: true, posthogReader: ph !== null, supabase: db !== null, servers: out, timestamp: new Date(nowMs).toISOString() });
}

async function sendFor(
  decision: Exclude<ReturnType<typeof decide>, { action: "none" }>,
  serverId: string,
  windows: WindowSample[],
  dedupHours: number,
  nowMs: number,
) {
  const table = windows.map(summarize).join("\n");
  if (decision.action === "alert") {
    return deliverAlert({
      kind: "alert",
      serverId,
      idempotencyKey: decision.alertKey,
      subject: `[SigRank] MCP persistence incident: ${serverId}`,
      text: [
        `MCP call persistence looks broken for server "${serverId}".`,
        `Evidence: ${decision.evidence.join(", ")} (${decision.badWindows} consecutive bad hourly windows).`,
        "Supabase exchange_mcp_calls is not keeping up with PostHog exchange_mcp_call, or inserts are failing.",
        "",
        "Recent windows (UTC):",
        table,
        "",
        `Incident: ${decision.incidentKey}. No further alerts for this incident until recovery (fallback dedup ${dedupHours}h if state is unavailable).`,
      ].join("\n"),
    });
  }
  return deliverAlert({
    kind: "recovery",
    serverId,
    idempotencyKey: `mcp-persist-recover-${serverId}-${Math.floor(nowMs / 3_600_000)}`,
    subject: `[SigRank] MCP persistence recovered: ${serverId}`,
    text: `MCP persistence for "${serverId}" is back in line with PostHog.\nIncident: ${decision.incidentKey}\n\nRecent windows (UTC):\n${table}`,
  });
}
