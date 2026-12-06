/**
 * app/api/cron/mcp-persistence-check/route.ts: hourly MCP persistence-integrity check.
 *
 * Compares Supabase exchange_mcp_calls with PostHog exchange_mcp_call events
 * (same population, production hosts only) over hourly samples ending >= 2h ago,
 * evaluated as rolling 6h and 24h windows (see lib/exchange/mcp-persistence-monitor.ts
 * for why hourly windows are blind at real volumes), and alerts by Resend email
 * on evidenced divergence or insert failures. PostHog capture is only a mirror and
 * never counts as delivery: incident state advances ONLY when an email is accepted;
 * otherwise nothing is saved, the next run retries, and this route returns 502.
 *
 * Blindness is reported too: if the PostHog reader (POSTHOG_PERSONAL_API_KEY +
 * POSTHOG_PROJECT_ID) or Supabase is unavailable the response carries
 * `degraded: [...]` and one "monitor degraded" email goes out per UTC day.
 *
 * Auth: Vercel Cron Authorization: Bearer <CRON_SECRET>, same as /api/cron/recompute.
 */

import { timingSafeEqual } from "node:crypto";
import {
  configFromEnv,
  decide,
  requiredHours,
  windowBounds,
  type WindowSample,
} from "@/lib/exchange/mcp-persistence-monitor";
import {
  MCP_SERVERS,
  countSupabaseRows,
  deliverAlert,
  fetchPostHogCounts,
  type DeliveryResult,
  getDb,
  loadState,
  recentRetentionCap,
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
    return Response.json({ ok: false, error: "not configured" }, { status: 500 });
  }
  const expected = Buffer.from(`Bearer ${cronSecret}`);
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const cfg = configFromEnv(process.env);
  const nowMs = Date.now();
  // Hourly samples: enough for the long rolling window plus streaks, plus a few for the degraded-mode baseline.
  const evalCount = requiredHours(cfg);
  const baselineCount = 6;
  const bounds = windowBounds(nowMs, evalCount + baselineCount, cfg);
  const db = getDb();
  const ph = await fetchPostHogCounts(bounds[0].startMs, bounds[bounds.length - 1].endMs);

  const degraded: string[] = [];
  if (ph === null) degraded.push("posthog_reader_unavailable");
  if (db === null) degraded.push("supabase_unconfigured");

  const out: Record<string, unknown> = {};
  const serverHealth: Record<string, { unavailableHours: number; stateAvailable: boolean; action: string }> = {};
  const unverifiedDrops: string[] = [];
  let deliveryFailed = false;
  for (const serverId of MCP_SERVERS) {
    const supa: Array<number | null> = [];
    for (let i = 0; i < bounds.length; i += 12) {
      const chunk = bounds.slice(i, i + 12);
      supa.push(...(await Promise.all(chunk.map((b) => (db ? countSupabaseRows(db, serverId, b.startMs, b.endMs) : Promise.resolve(null))))));
    }
    const samples: WindowSample[] = bounds.map((b, i) => ({
      startMs: b.startMs,
      endMs: b.endMs,
      // A missing row in a complete, untruncated PostHog result is a true 0 (fetchPostHogCounts returns null otherwise).
      posthog: ph ? (ph.calls.get(`${serverId}:${b.startMs}`) ?? 0) : null,
      supabase: supa[i],
      insertFailures: ph ? (ph.failures.get(`${serverId}:${b.startMs}`) ?? 0) : null,
    }));
    // Degraded-mode baseline: median hourly Supabase count of the earliest readable hours, ignoring the evaluated tail.
    const baselineHours = samples.slice(0, baselineCount).map((s) => s.supabase).filter((n): n is number => n !== null);
    const baseline = median(baselineHours);
    const windows = samples.slice(baselineCount).map((s) => ({ ...s, baseline }));

    const state = await loadState(db, serverId);
    if (state === "unavailable" && !degraded.includes("incident_state_unavailable")) degraded.push("incident_state_unavailable");
    const evaluated = decide({ serverId, windows, state, nowMs, config: cfg });
    const baselineDrop = evaluated.action === "alert" && evaluated.evidence.length > 0 &&
      evaluated.evidence.every((item) => item === "baseline_drop") ? evaluated : null;
    if (baselineDrop) {
      unverifiedDrops.push(`${serverId}: Supabase volume fell below its recent baseline in ${baselineDrop.badWindows} rolling windows. PostHog was unreadable; this does not establish lost calls.`);
    }
    // Keep a baseline-only signal out of incident state. Do not close an
    // existing incident while the comparison source is unavailable.
    const decision = baselineDrop || (ph === null && evaluated.action === "recover")
      ? { action: "none" as const, reason: baselineDrop ? "unverified_baseline_drop" : "recovery_unverified" }
      : evaluated;
    const delivered: DeliveryResult | null =
      decision.action === "none" ? null : await sendFor(decision, serverId, windows, cfg.fallbackDedupHours, state !== "unavailable");

    let stateSaved: boolean | null = null;
    if (decision.action !== "none") {
      if (delivered?.email) {
        if (decision.action === "alert") {
          const openedAtMs = state !== "unavailable" && state.open ? (state.openedAtMs ?? nowMs) : nowMs;
          stateSaved = await saveState(db, serverId, { open: true, incidentKey: decision.incidentKey, openedAtMs, lastAlertAtMs: nowMs, severity: decision.severity });
        } else {
          stateSaved = await saveState(db, serverId, { open: false, incidentKey: null, openedAtMs: null, lastAlertAtMs: nowMs, severity: null });
        }
        // Known limitation: if the email went out but the save fails, the next run sees no open
        // incident and alerts again. The run reports deliveryFailed (fails loud, never silent), and
        // the incident-scoped Resend idempotency key dedupes a repeat inside its window.
        // With no readable state there is nothing to save: Resend's incident-scoped idempotency key dedupes retries.
        if (state === "unavailable") stateSaved = null;
        else if (!stateSaved) deliveryFailed = true;
      } else {
        // Not delivered: leave incident state untouched so the next run retries.
        deliveryFailed = true;
      }
    }
    serverHealth[serverId] = {
      unavailableHours: supa.filter((count) => count === null).length,
      stateAvailable: state !== "unavailable",
      action: decision.action,
    };
    out[serverId] = {
      action: decision.action,
      reason: decision.reason,
      severity: decision.action === "alert" ? decision.severity : null,
      stateAvailable: state !== "unavailable",
      delivered,
      stateSaved,
      windows: windows.slice(-8).map(summarize),
    };
  }

  let degradedNotice: DeliveryResult | null = null;
  if (degraded.length) {
    const day = new Date(nowMs).toISOString().slice(0, 10);
    degradedNotice = await deliverAlert({
      kind: "degraded",
      serverId: "monitor",
      mirror: false,
      idempotencyKey: `mcp-persist-degraded-${day}`,
      subject: "[SigRank] MCP persistence monitor is degraded",
      text: [
        "The MCP persistence monitor cannot see everything it needs, so an incident could go unnoticed.",
        `Degraded: ${degraded.join(", ")}.`,
        ...(degraded.includes("posthog_reader_unavailable") ? ["PostHog counts were unavailable; see the monitor runtime logs for the failure type."] : []),
        ...(degraded.includes("supabase_unconfigured") ? ["Supabase service credentials are unavailable in this environment."] : []),
        ...(degraded.includes("incident_state_unavailable") ? ["Incident state was unreadable; falling back to email provider deduplication."] : []),
        ...unverifiedDrops.map((drop) => `Unverified baseline drop: ${drop}`),
        "",
        "This notice is sent at most once per UTC day while the condition lasts.",
      ].join("\n"),
    });
  }

  // The daily retention job's row ceiling fired (a flood): say so, once per run (Resend dedupes by run id).
  const cap = await recentRetentionCap(db);
  const capNotice: DeliveryResult | null = cap
    ? await deliverAlert({
        kind: "degraded",
        serverId: "retention",
        mirror: false,
        idempotencyKey: `mcp-retention-cap-${cap.id}`,
        subject: "[SigRank] MCP call log hit its row ceiling",
        text: `The daily retention job (mcp_calls_retention, run ${cap.ranAt}) deleted ${cap.deletedByCap} rows early to stay under the row ceiling. Per-request detail for those rows is gone; their counts are in exchange_mcp_calls_daily. Likely a request flood: check rejection rows (metadata.rejection) and ip_hash concentration.`,
      })
    : null;

  console.info("[mcp-persistence-check] health", JSON.stringify({
    ok: !deliveryFailed,
    posthogReader: ph !== null,
    supabaseConfigured: db !== null,
    degraded,
    checkedHours: bounds.length,
    servers: serverHealth,
  }));

  return Response.json(
    {
      ok: !deliveryFailed,
      retentionCap: cap ? { ...cap, notice: capNotice } : null,
      posthogReader: ph !== null,
      supabase: db !== null,
      degraded,
      degradedNotice,
      servers: out,
      timestamp: new Date(nowMs).toISOString(),
    },
    { status: deliveryFailed ? 502 : 200 },
  );
}

async function sendFor(
  decision: Exclude<ReturnType<typeof decide>, { action: "none" }>,
  serverId: string,
  windows: WindowSample[],
  dedupHours: number,
  stateAvailable: boolean,
): Promise<DeliveryResult> {
  const table = windows.slice(-12).map(summarize).join("\n");
  if (decision.action === "alert") {
    const warning = decision.severity === "warning";
    return deliverAlert({
      kind: warning ? "warning" : "alert",
      serverId,
      idempotencyKey: decision.alertKey,
      // Mirror once per incident: not in fallback mode, where every hourly run would re-mirror.
      mirror: stateAvailable,
      subject: warning
        ? `[SigRank] MCP persistence warning (partial loss): ${serverId}`
        : `[SigRank] MCP persistence incident${decision.reason === "incident_escalated" ? " (escalated from warning)" : ""}: ${serverId}`,
      text: [
        warning
          ? `Supabase is persistently missing a small share of MCP calls for server "${serverId}" (partial loss, below the severe threshold).`
          : `MCP call persistence looks broken for server "${serverId}".`,
        `Evidence: ${decision.evidence.join(", ")} (${decision.badWindows} consecutive ${warning ? "24h" : "bad"} rolling windows).`,
        "Supabase exchange_mcp_calls is not keeping up with PostHog exchange_mcp_call (same population: production or absent host, no rejections, no probe discovery), or inserts are failing.",
        "",
        "Latest hourly samples (UTC):",
        table,
        "",
        `Incident: ${decision.incidentKey}${decision.reason === "incident_renotify" ? " (still unresolved: reminder)" : ""}. ` +
          `No further alerts for this incident until the reminder interval or recovery (fallback dedup ${dedupHours}h if state is unavailable).`,
      ].join("\n"),
    });
  }
  return deliverAlert({
    kind: "recovery",
    serverId,
    idempotencyKey: decision.alertKey,
    mirror: stateAvailable,
    subject: `[SigRank] MCP persistence ${decision.reason === "no_evidence_stale" ? "incident closed (no traffic to confirm)" : "recovered"}: ${serverId}`,
    text: `MCP persistence for "${serverId}" ${decision.reason === "no_evidence_stale" ? "has shown no evidence of the problem for a full day (traffic too low to confirm recovery); closing the incident" : "is back in line with PostHog"}.\nIncident: ${decision.incidentKey}\n\nLatest hourly samples (UTC):\n${table}`,
  });
}
