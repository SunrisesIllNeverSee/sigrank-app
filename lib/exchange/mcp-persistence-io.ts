/**
 * lib/exchange/mcp-persistence-io.ts — I/O adapters for the persistence monitor.
 * Every adapter reports failure as null/"unavailable" instead of throwing so the
 * checker can fail open to alerting.
 */

import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { captureServer } from "@/lib/infra/posthog/server";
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

/**
 * Reads hourly counts via the HogQL query API. Needs POSTHOG_PERSONAL_API_KEY
 * and POSTHOG_PROJECT_ID. Returns null when unconfigured or on any error.
 */
export async function fetchPostHogCounts(
  sinceMs: number,
  untilMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<PostHogCounts | null> {
  const key = process.env.POSTHOG_PERSONAL_API_KEY;
  const project = process.env.POSTHOG_PROJECT_ID;
  if (!key || !project || !/^\d+$/.test(project)) return null;
  const host = (process.env.POSTHOG_API_HOST ?? "https://us.posthog.com").replace(/\/+$/, "");
  const since = Math.floor(sinceMs / 1000);
  const until = Math.floor(untilMs / 1000);
  // Numeric epoch bounds only: no string interpolation of untrusted values, tz-independent buckets.
  const query = `SELECT event, toString(properties.server_id) AS server_id, intDiv(toUnixTimestamp(timestamp), 3600) AS hr, count() AS n ` +
    `FROM events WHERE event IN ('exchange_mcp_call', 'mcp_persistence_insert_failed') ` +
    `AND toUnixTimestamp(timestamp) >= ${since} AND toUnixTimestamp(timestamp) < ${until} GROUP BY event, server_id, hr`;
  try {
    const res = await fetchImpl(`${host}/api/projects/${project}/query/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { results?: Array<[string, string, number, number]> };
    if (!Array.isArray(body.results)) return null;
    const calls = new Map<string, number>();
    const failures = new Map<string, number>();
    for (const [event, serverId, hr, n] of body.results) {
      const k = `${serverId}:${Number(hr) * 3_600_000}`;
      (event === "exchange_mcp_call" ? calls : failures).set(k, Number(n));
    }
    return { calls, failures };
  } catch {
    return null;
  }
}

/* --------------------------------- Supabase --------------------------------- */

/**
 * Count rows comparable to PostHog: everything except initialize/tools_list
 * probe traffic (which PostHog skips). Returns null on any error.
 */
export async function countSupabaseRows(db: Db, serverId: string, startMs: number, endMs: number): Promise<number | null> {
  try {
    const { count, error } = await db
      .from("exchange_mcp_calls")
      .select("id", { count: "exact", head: true })
      .eq("server_id", serverId)
      .gte("occurred_at", new Date(startMs).toISOString())
      .lt("occurred_at", new Date(endMs).toISOString())
      .or("operation.not.in.(initialize,tools_list),metadata->>is_probe.is.null,metadata->>is_probe.neq.true");
    if (error || count === null) return null;
    return count;
  } catch {
    return null;
  }
}

export async function loadState(db: Db | null, serverId: string): Promise<StateInput> {
  if (!db) return "unavailable";
  try {
    const { data, error } = await db.from(STATE_TABLE).select("*").eq("server_id", serverId).maybeSingle();
    if (error) return "unavailable";
    const row = data as { open: boolean; incident_key: string | null; opened_at: string | null; last_alert_at: string | null } | null;
    if (!row) return { open: false, incidentKey: null, openedAtMs: null, lastAlertAtMs: null };
    return {
      open: row.open,
      incidentKey: row.incident_key,
      openedAtMs: row.opened_at ? Date.parse(row.opened_at) : null,
      lastAlertAtMs: row.last_alert_at ? Date.parse(row.last_alert_at) : null,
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
      updated_at: new Date().toISOString(),
    });
    return !error;
  } catch {
    return false;
  }
}

/* ---------------------------------- Alerts ---------------------------------- */

export interface AlertMessage {
  kind: "alert" | "recovery";
  serverId: string;
  subject: string;
  text: string;
  /** Resend idempotency key; deterministic so a repeat within the bucket is deduped provider-side. */
  idempotencyKey: string;
}

/** Sends via Resend (independent of Supabase) and mirrors to PostHog. Returns which channels accepted. */
export async function deliverAlert(msg: AlertMessage): Promise<{ email: boolean; posthog: boolean }> {
  let email = false;
  const apiKey = process.env.RESEND_API_KEY;
  if (apiKey) {
    try {
      const resend = new Resend(apiKey);
      const { error } = await resend.emails.send(
        {
          from: "SigRank <hello@signalaf.com>",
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
  let posthog: boolean;
  try {
    await captureServer("mcp-persistence-monitor", msg.kind === "alert" ? "mcp_persistence_alert" : "mcp_persistence_recovered", {
      server_id: msg.serverId,
      $process_person_profile: false,
    });
    posthog = true; // captureServer never throws and cannot report delivery; best effort.
  } catch {
    posthog = false;
  }
  return { email, posthog };
}

export function summarize(w: WindowSample): string {
  const t = new Date(w.startMs).toISOString().slice(0, 16) + "Z";
  return `${t} posthog=${w.posthog ?? "n/a"} supabase=${w.supabase ?? "n/a"} insert_failures=${w.insertFailures ?? "n/a"}`;
}
