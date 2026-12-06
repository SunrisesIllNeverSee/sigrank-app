/**
 * lib/exchange/mcp-persistence-io.ts — I/O adapters for the persistence monitor.
 * Every adapter reports failure as null/"unavailable" instead of throwing so the
 * checker can fail open to alerting.
 */

import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { captureServer } from "@/lib/infra/posthog/server";
import { DISCOVERY_OPERATIONS, PRODUCTION_HOSTS } from "@/lib/exchange/mcp-observability";
import type { IncidentState, StateInput, WindowSample } from "./mcp-persistence-monitor";

export const MCP_SERVERS = ["sigrank", "contribution-exchange"] as const;
export type McpServer = (typeof MCP_SERVERS)[number];

const STATE_TABLE = "mcp_persistence_monitor_state";

type Db = ReturnType<typeof createClient>;

export function getDb(): Db | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/* ---------------------------------- PostHog --------------------------------- */

export interface PostHogCounts {
  /** key: `${server_id}:${windowStartMs}` */
  calls: Map<string, number>;
  failures: Map<string, number>;
}

/** Max rows the HogQL read may return; reaching it is treated as truncation (error), never as zeros. */
export const POSTHOG_ROW_LIMIT = 1000;

/**
 * THE monitored population, defined once and rendered for both stores
 * (buildHogql for PostHog, SUPABASE_POPULATION_FILTERS for PostgREST,
 * populationSql for read-only reconciliation). Both sides read the same
 * fields, written from the same McpCallRecord in recordMcpCall:
 *   - server_id in MCP_SERVERS;
 *   - not a pre-handler rejection (rejections are mcp_request_rejected in PostHog);
 *   - not (probe AND discovery operation): PostHog never receives those;
 *   - host bucket is a production host OR absent. Absent counts on BOTH sides
 *     (a record without host has none in Supabase metadata and none in PostHog),
 *     so preview/"other" traffic is excluded from both and nothing is excluded
 *     from only one side.
 * Rows written before metadata.host / metadata.is_probe existed (before
 * 2026-12-01 17:08Z for is_probe; before this change for host) count as
 * included on the Supabase side; that only ever raises the Supabase count
 * (never a false alert) and ages out of the 24h window after deploy.
 * Checked against live read-only Supabase and PostHog counts on 2026-12-02:
 * the two sides matched hour for hour.
 */
export const MONITOR_POPULATION = {
  servers: MCP_SERVERS,
  productionHosts: PRODUCTION_HOSTS,
  discoveryOperations: DISCOVERY_OPERATIONS,
} as const;

const sqlList = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(", ");
const hostList = sqlList(PRODUCTION_HOSTS);
const restList = (xs: readonly string[]) => xs.map((x) => `"${x}"`).join(",");

/** PostgREST `or` groups (ANDed together) selecting the monitored population. */
export const SUPABASE_POPULATION_FILTERS: readonly string[] = [
  `operation.not.in.(${restList(DISCOVERY_OPERATIONS)}),metadata->>is_probe.is.null,metadata->>is_probe.neq.true`,
  "metadata->>rejection.is.null,metadata->>rejection.neq.true",
  `metadata->>host.is.null,metadata->>host.in.(${restList(PRODUCTION_HOSTS)})`,
];

/** The same population as a SQL predicate on exchange_mcp_calls (read-only reconciliation / tests). */
export function populationSql(): string {
  return (
    `server_id IN (${sqlList(MCP_SERVERS)}) ` +
    `AND (operation NOT IN (${sqlList(DISCOVERY_OPERATIONS)}) OR metadata->>'is_probe' IS NULL OR metadata->>'is_probe' <> 'true') ` +
    `AND (metadata->>'rejection' IS NULL OR metadata->>'rejection' <> 'true') ` +
    `AND (metadata->>'host' IS NULL OR metadata->>'host' IN (${hostList}))`
  );
}

/**
 * Builds the HogQL query for MONITOR_POPULATION. exchange_mcp_call already
 * excludes rejections and probe discovery at emit time (recordMcpCall), so only
 * server and host are filtered here; host uses ifNull so an absent host matches
 * the Supabase "metadata->>host IS NULL" branch. mcp_persistence_insert_failed:
 * same host rule, never `client_unconfigured` (a missing-config signal, not a failed write).
 * Numeric epoch bounds only (no string interpolation of untrusted values).
 * Explicit ORDER BY and LIMIT so truncation is detectable.
 */
export function buildHogql(sinceMs: number, untilMs: number): string {
  const since = Math.floor(sinceMs / 1000);
  const until = Math.floor(untilMs / 1000);
  const servers = MCP_SERVERS.map((s) => `'${s}'`).join(", ");
  return (
    `SELECT event, toString(properties.server_id) AS server_id, intDiv(toUnixTimestamp(timestamp), 3600) AS hr, count() AS n ` +
    `FROM events WHERE (` +
    `event = 'exchange_mcp_call' OR ` +
    `(event = 'mcp_persistence_insert_failed' AND ifNull(toString(properties.error_class), '') != 'client_unconfigured')` +
    `) AND ifNull(toString(properties.host), '') IN (${hostList}, '') ` +
    `AND toString(properties.server_id) IN (${servers}) ` +
    `AND toUnixTimestamp(timestamp) >= ${since} AND toUnixTimestamp(timestamp) < ${until} ` +
    `GROUP BY event, server_id, hr ORDER BY hr ASC, server_id ASC, event ASC LIMIT ${POSTHOG_ROW_LIMIT}`
  );
}

type PostHogReadFailure =
  | "invalid_config"
  | "http_error"
  | "timeout"
  | "network_error"
  | "invalid_response"
  | "row_limit";

// Only log our own reason codes, attempt number, elapsed time, and HTTP status.
// Never log the URL, query, request/response body, credentials, or exception.
function logPostHogReadFailure(reason: PostHogReadFailure, attempt: number, startedAt: number, status?: number) {
  console.warn("[mcp-persistence-check] PostHog read failed", JSON.stringify({
    reason, attempt, elapsedMs: Date.now() - startedAt, ...(status === undefined ? {} : { status }),
  }));
}

/**
 * Reads hourly counts via the HogQL query API; returns null if the result is
 * unavailable or incomplete. Retry a transient failure once, with a shorter
 * retry deadline to leave time for Supabase reconciliation and email.
 */
export async function fetchPostHogCounts(
  sinceMs: number,
  untilMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<PostHogCounts | null> {
  const key = process.env.POSTHOG_PERSONAL_API_KEY;
  const project = process.env.POSTHOG_PROJECT_ID;
  if (!key || !project || !/^\d+$/.test(project)) {
    logPostHogReadFailure("invalid_config", 0, Date.now());
    return null;
  }
  const host = (process.env.POSTHOG_API_HOST ?? "https://us.posthog.com").replace(/\/+$/, "");
  const query = buildHogql(sinceMs, untilMs);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const startedAt = Date.now();
    const signal = AbortSignal.timeout(attempt === 1 ? 20_000 : 8_000);
    let status: number | undefined;
    try {
      const res = await fetchImpl(`${host}/api/projects/${project}/query/`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
        signal,
      });
      status = res.status;
      if (!res.ok) {
        logPostHogReadFailure("http_error", attempt, startedAt, status);
        void res.body?.cancel().catch(() => {});
        if (attempt === 1 && (status === 408 || status === 429 || status >= 500)) continue;
        return null;
      }
      const body = (await res.json()) as { results?: unknown[] } | null;
      if (!Array.isArray(body?.results)) {
        logPostHogReadFailure("invalid_response", attempt, startedAt, status);
        return null;
      }
      if (body.results.length >= POSTHOG_ROW_LIMIT) {
        logPostHogReadFailure("row_limit", attempt, startedAt, status);
        return null;
      }
      const calls = new Map<string, number>();
      const failures = new Map<string, number>();
      for (const row of body.results) {
        if (!Array.isArray(row) || row.length < 4 || !Number.isFinite(Number(row[2])) || !Number.isFinite(Number(row[3]))) {
          logPostHogReadFailure("invalid_response", attempt, startedAt, status);
          return null;
        }
        const [event, serverId, hr, n] = row;
        const k = `${serverId}:${Number(hr) * 3_600_000}`;
        (event === "exchange_mcp_call" ? calls : failures).set(k, Number(n));
      }
      return { calls, failures };
    } catch (error) {
      const reason = signal.aborted ? "timeout" : error instanceof SyntaxError ? "invalid_response" : "network_error";
      logPostHogReadFailure(reason, attempt, startedAt, status);
      if (reason === "invalid_response") return null;
    }
  }
  return null;
}

/* --------------------------------- Supabase --------------------------------- */

/**
 * Count rows of MONITOR_POPULATION (see above) for one server and hour.
 * Returns null on any error.
 */
export async function countSupabaseRows(db: Db, serverId: string, startMs: number, endMs: number): Promise<number | null> {
  try {
    const { count, error } = await db
      .from("exchange_mcp_calls")
      .select("id", { count: "exact", head: true })
      .eq("server_id", serverId)
      .gte("occurred_at", new Date(startMs).toISOString())
      .lt("occurred_at", new Date(endMs).toISOString())
      .or(SUPABASE_POPULATION_FILTERS[0])
      .or(SUPABASE_POPULATION_FILTERS[1])
      .or(SUPABASE_POPULATION_FILTERS[2]);
    if (error || count === null) return null;
    return count;
  } catch {
    return null;
  }
}

/**
 * Most recent retention run (migration 0062) in the last 26h whose row ceiling
 * had to delete rows early. Null when none, or the table does not exist yet.
 */
export async function recentRetentionCap(db: Db | null): Promise<{ id: number; ranAt: string; deletedByCap: number } | null> {
  if (!db) return null;
  try {
    const since = new Date(Date.now() - 26 * 3_600_000).toISOString();
    const { data, error } = await db
      .from("mcp_calls_retention_runs")
      .select("id, ran_at, result")
      .gte("ran_at", since)
      .eq("result->>cap_fired", "true")
      .order("ran_at", { ascending: false })
      .limit(1);
    if (error || !Array.isArray(data) || data.length === 0) return null;
    const row = data[0] as unknown as { id: number; ran_at: string; result: { deleted_by_cap?: number } };
    return { id: row.id, ranAt: row.ran_at, deletedByCap: Number(row.result?.deleted_by_cap ?? 0) };
  } catch {
    return null;
  }
}

export async function loadState(db: Db | null, serverId: string): Promise<StateInput> {
  if (!db) return "unavailable";
  try {
    const { data, error } = await db.from(STATE_TABLE).select("*").eq("server_id", serverId).maybeSingle();
    if (error) return "unavailable";
    const row = data as { open: boolean; incident_key: string | null; opened_at: string | null; last_alert_at: string | null; severity?: string | null } | null;
    if (!row) return { open: false, incidentKey: null, openedAtMs: null, lastAlertAtMs: null, severity: null };
    return {
      open: row.open,
      incidentKey: row.incident_key,
      openedAtMs: row.opened_at ? Date.parse(row.opened_at) : null,
      lastAlertAtMs: row.last_alert_at ? Date.parse(row.last_alert_at) : null,
      severity: row.severity === "warning" ? "warning" : row.severity === "severe" ? "severe" : null,
    };
  } catch {
    return "unavailable";
  }
}

export async function saveState(db: Db | null, serverId: string, s: IncidentState): Promise<boolean> {
  if (!db) return false;
  try {
    const { error } = await (db.from(STATE_TABLE) as unknown as {
      upsert: (row: Record<string, unknown>) => Promise<{ error: unknown }>;
    }).upsert({
      server_id: serverId,
      open: s.open,
      incident_key: s.incidentKey,
      opened_at: s.openedAtMs ? new Date(s.openedAtMs).toISOString() : null,
      last_alert_at: s.lastAlertAtMs ? new Date(s.lastAlertAtMs).toISOString() : null,
      severity: s.open ? (s.severity ?? "severe") : null,
      updated_at: new Date().toISOString(),
    });
    return !error;
  } catch {
    return false;
  }
}

/* ---------------------------------- Alerts ---------------------------------- */

export interface AlertMessage {
  kind: "alert" | "warning" | "recovery" | "degraded";
  serverId: string;
  subject: string;
  text: string;
  /** Resend idempotency key. Incident-scoped (see decide()), so a flapping incident never reuses another incident's key. */
  idempotencyKey: string;
  /** Mirror a PostHog event for dashboards. Best effort; never counts as delivery. */
  mirror?: boolean;
}

export interface DeliveryResult {
  /** True only when Resend accepted the email. This is the ONLY channel that counts as delivered. */
  email: boolean;
  /** Best-effort PostHog mirror attempted (captureServer cannot confirm delivery); informational only. */
  posthogMirrored: boolean;
}

const MIRROR_EVENT = {
  alert: "mcp_persistence_alert",
  warning: "mcp_persistence_warning",
  recovery: "mcp_persistence_recovered",
  degraded: "mcp_persistence_monitor_degraded",
} as const;

/**
 * Sends via Resend (independent of Supabase) and optionally mirrors to PostHog.
 * Delivery is truthful: PostHog capture is fire-and-forget (it silently no-ops
 * without POSTHOG_KEY and cannot confirm ingestion), so only an accepted Resend
 * send counts. Callers must advance incident state only when `email` is true.
 */
export async function deliverAlert(msg: AlertMessage): Promise<DeliveryResult> {
  let email = false;
  const apiKey = process.env.RESEND_API_KEY;
  if (apiKey) {
    try {
      const resend = new Resend(apiKey);
      const { error } = await resend.emails.send(
        {
          from: process.env.MCP_ALERT_EMAIL_FROM ?? "SigRank <hello@signalaf.com>",
          to: process.env.MCP_ALERT_EMAIL_TO ?? "hello@signalaf.com",
          subject: msg.subject,
          text: msg.text,
        },
        { idempotencyKey: msg.idempotencyKey },
      );
      email = !error;
    } catch {
      email = false;
    }
  }
  let posthogMirrored = false;
  if (msg.mirror !== false) {
    try {
      await captureServer("mcp-persistence-monitor", MIRROR_EVENT[msg.kind], {
        server_id: msg.serverId,
        email_accepted: email,
        $process_person_profile: false,
      });
      posthogMirrored = true;
    } catch {
      posthogMirrored = false;
    }
  }
  return { email, posthogMirrored };
}

export function summarize(w: WindowSample): string {
  const t = new Date(w.startMs).toISOString().slice(0, 16) + "Z";
  return `${t} posthog=${w.posthog ?? "n/a"} supabase=${w.supabase ?? "n/a"} insert_failures=${w.insertFailures ?? "n/a"}`;
}
