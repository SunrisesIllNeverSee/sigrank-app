/**
 * lib/exchange/mcp-observability.ts — Durable MCP call recording.
 *
 * Records every MCP operation (initialize, tools/list, tools/call) to the
 * exchange_mcp_calls table. This is the protocol-level analytics layer.
 *
 * Separation of concerns:
 * - This module records the MCP/Site Tool call (transport analytics)
 * - exchange_events and exchange_encounters record business events
 * - They are correlated by request_id
 * - A single MCP call is recorded ONCE here, even if it also triggers
 *   a business event
 *
 * Privacy:
 * - No raw authorization headers, API keys, or admin secrets
 * - No full prompts or unnecessary request bodies
 * - IP is hashed (SHA-256, first 16 hex chars) if present
 * - Agent identity is the actor ID or a hash of the agent key
 */

import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { captureServer } from "@/lib/infra/posthog/server";
import { isProbeRequest, mcpSurface } from "@/lib/mcp/traffic";
import { bucketToolOutcome } from "@/lib/mcp/tool-result";
import { attributeClient, boundClientField, bucketProtocolRevision } from "@/lib/mcp/client-attribution";

export { boundClientField };

export type McpServerId = "sigrank" | "contribution-exchange" | "analyst";
export type McpTransport = "remote_mcp" | "webmcp" | "direct_http";
/**
 * `initialize` / `tools_list` keep their historical meaning (legacy sessionful
 * lifecycle). A successful stateless 2026-07-28 `server/discover` is recorded
 * separately as `server_discover` (migration 0064), so it never inflates the
 * legacy initialize/tools_list series.
 * `tools_call` means a tools/call request that reached tool handling. Methods
 * the server does not implement are `unsupported_method` (real method name in
 * metadata.method); unparseable or malformed requests are `invalid_request`.
 */
export type McpOperation =
  | "initialize"
  | "tools_list"
  | "server_discover"
  | "tools_call"
  | "unsupported_method"
  | "invalid_request";
export type McpResult = "success" | "error" | "denied" | "rate_limited" | "invalid_request";
export type McpAuthTier = "anonymous" | "actor" | "agent" | "proposer" | "admin";

export interface McpCallRecord {
  request_id?: string;
  server_id: McpServerId;
  transport: McpTransport;
  operation: McpOperation;
  tool_name?: string;
  target_domain?: string;
  agent_identity?: string;
  auth_tier?: McpAuthTier;
  scopes?: string[];
  client_name?: string;
  client_version?: string;
  /** Transient only; never persist or export raw user-agent or version strings. */
  user_agent?: string;
  /** initialize params.clientInfo (untrusted). Transient: only bounded attribution buckets are stored. */
  client_info?: unknown;
  protocol_version?: unknown;
  known_tool?: boolean;
  tool_outcome?: string;
  /** Site the request was served on (e.g. signalaf.com); lowercase hostname, no port. */
  host?: string;
  result: McpResult;
  error_code?: string;
  duration_ms?: number;
  idempotent_replay?: boolean;
  signal_id?: string;
  attempt_id?: string;
  proposal_id?: string;
  ip_hash?: string;
  metadata?: Record<string, unknown>;
}

let supabaseAdmin: ReturnType<typeof createClient> | null = null;

function getAdminClient() {
  if (supabaseAdmin) return supabaseAdmin;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  supabaseAdmin = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return supabaseAdmin;
}

/** Keyed IP hash for privacy-safe storage (see lib/infra/ip-hash). */
export { hashIp } from "@/lib/infra/ip-hash";

/** Method names from the MCP spec; anything else is bucketed as "other" in analytics. */
const KNOWN_MCP_METHODS = new Set([
  "initialize", "ping", "tools/list", "tools/call", "resources/list", "resources/read",
  "resources/templates/list", "resources/subscribe", "resources/unsubscribe",
  "prompts/list", "prompts/get", "completion/complete", "logging/setLevel",
  "sampling/createMessage", "roots/list", "elicitation/create",
  "notifications/initialized", "notifications/cancelled", "notifications/progress",
  "notifications/roots/list_changed", "notifications/tools/list_changed",
  "notifications/resources/list_changed", "notifications/resources/updated",
  "notifications/prompts/list_changed", "notifications/message",
]);

/** Client-supplied method names never go into PostHog raw: known names as-is, the rest "other". */
export function bucketMcpMethod(method: string): string {
  return KNOWN_MCP_METHODS.has(method) ? method : "other";
}

/**
 * Derive a privacy-safe agent identity from request headers.
 * Never stores raw keys — uses actor ID or hashed agent key.
 */
export function deriveAgentIdentity(
  _actorId: string | null | undefined,
  agentKey: string | null | undefined,
): string | undefined {
  // The x-exchange-actor-id header is an unverified claim and is never used as an identity
  //. Only a hash of the presented key is derived here; recordMcpCall additionally
  // stores it only when the validated auth tier is not anonymous.
  if (agentKey) {
    return "key_" + createHash("sha256").update(agentKey).digest("hex").slice(0, 12);
  }
  return undefined;
}

/** Bounds for client-derived strings before they reach Supabase or PostHog. */
const HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
export function boundTargetDomain(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const d = v.trim().toLowerCase();
  return HOSTNAME_RE.test(d) ? d : null;
}
export function boundRequestId(v: unknown): string | null {
  return typeof v === "string" && /^[A-Za-z0-9._:-]{1,64}$/.test(v) ? v : null;
}
export function boundResourceId(v: unknown): string | null {
  return typeof v === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(v) ? v : null;
}
export function boundAgentIdentity(v: unknown): string | null {
  return typeof v === "string" && /^key_[0-9a-f]{12}$/.test(v) ? v : null;
}
const boundMethod = (v: unknown): string | undefined =>
  typeof v === "string" && /^[A-Za-z0-9_./-]{1,64}$/.test(v) ? v : "other";

/**
 * Discovery operations: what probe/scanner traffic mostly is. Probe rows of these
 * operations are kept in Supabase but not exported to PostHog; the persistence
 * monitor applies the same rule on both sides (lib/exchange/mcp-persistence-io.ts).
 */
export const DISCOVERY_OPERATIONS = ["initialize", "tools_list", "server_discover"] as const satisfies readonly McpOperation[];
const DISCOVERY_SET = new Set<string>(DISCOVERY_OPERATIONS);

/** Same buckets as attribution's protocol_revision (one served-version list: lib/mcp/contract.ts). */
export const bucketProtocolVersion = bucketProtocolRevision;

/**
 * Derive auth tier from scopes.
 */
export function deriveAuthTier(scopes: Set<string>): McpAuthTier {
  if (scopes.has("exchange:propose")) return "proposer";
  if (scopes.has("exchange:attempt")) return "actor";
  return "anonymous";
}

/**
 * Coarse, payload-free class for a failed insert. Never includes the message
 * text; only a bounded enum is exported to PostHog.
 */
export function classifyInsertError(err: unknown): string {
  const e = (err ?? {}) as { code?: unknown; message?: unknown };
  const code = typeof e.code === "string" ? e.code : "";
  const msg = typeof e.message === "string" ? e.message.toLowerCase() : "";
  if (code === "23514") return "check_violation";
  if (code === "23502") return "not_null_violation";
  if (code === "23505") return "unique_violation";
  if (code === "42501" || msg.includes("row-level security") || msg.includes("permission denied")) return "permission";
  if (code === "42P01" || code === "PGRST205" || msg.includes("does not exist")) return "missing_relation";
  if (code.startsWith("22")) return "data_exception";
  if (msg.includes("jwt") || msg.includes("api key") || msg.includes("apikey")) return "auth";
  if (msg.includes("fetch failed") || msg.includes("network") || msg.includes("timeout") || msg.includes("econn")) return "network";
  if (code.startsWith("PGRST")) return "postgrest";
  return "unknown";
}

/** Hosts that count as production traffic for persistence monitoring (see lib/infra/request-host.ts). */
export const PRODUCTION_HOSTS = ["signalaf.com", "www.signalaf.com", "analyst.signalaf.com"] as const;

/**
 * Insert-failure events are sampled per serverless instance and per server:
 * at most one per server per INSERT_FAILURE_SAMPLE_MS, carrying the number of
 * that server's failures suppressed since its previous event, so one server's
 * failures never hide another's from the monitor. This bounds the extra outbound PostHog flush an outage
 * adds to every failed request. The bound is per instance (module state is
 * not shared), so N warm instances emit up to N events per interval; the
 * monitor needs only a handful of events per window as evidence.
 */
export const INSERT_FAILURE_SAMPLE_MS = 30_000;
const failureSamplers = new Map<string, { lastAt: number; suppressed: number }>();
export function resetInsertFailureSampler(): void {
  failureSamplers.clear();
}

/**
 * Report a failed durable insert independently of Supabase, as a payload-free
 * PostHog event, so persistence incidents are visible even when the table is empty.
 * Sampled (see INSERT_FAILURE_SAMPLE_MS). `client_unconfigured` is only reported
 * on production deployments: previews and local dev legitimately have no
 * Supabase client and must not look like an incident.
 */
async function reportInsertFailure(record: McpCallRecord, errorClass: string): Promise<void> {
  if (errorClass === "client_unconfigured" && process.env.VERCEL_ENV !== "production") return;
  const now = Date.now();
  const sampler = failureSamplers.get(record.server_id);
  if (sampler && now - sampler.lastAt < INSERT_FAILURE_SAMPLE_MS) {
    sampler.suppressed += 1;
    return;
  }
  const suppressed = sampler?.suppressed ?? 0;
  failureSamplers.set(record.server_id, { lastAt: now, suppressed: 0 });
  await captureServer("mcp-persistence", "mcp_persistence_insert_failed", {
    server_id: record.server_id,
    operation: record.operation,
    transport: record.transport,
    error_class: errorClass,
    host: record.host ?? null,
    suppressed_since_last: suppressed,
    $process_person_profile: false,
  }).catch(() => {});
}

/**
 * Record an MCP call to the durable observability table.
 * Failures are non-fatal — observability should never break the request.
 */
export async function recordMcpCall(record: McpCallRecord): Promise<void> {
  try {
    const client = getAdminClient();
    if (!client) {
      await reportInsertFailure(record, "client_unconfigured"); // prod deployments only
      return; // No Supabase configured
    }

    const probe = isProbeRequest(record.client_name ?? "", record.user_agent ?? "", record.tool_name ?? "");
    // Pre-handler rejections (origin 403, rate limit, malformed body) are not calls:
    // they get their own traffic class and PostHog event so adoption counts never include them.
    const rejected = record.metadata?.rejection === true;
    const traffic = rejected ? "rejected" : probe ? "probe" : "client";
    // Bounded copies of the client-controlled header strings are what get stored/exported;
    // the raw values are used only for classification above and attribution below.
    const clientName = boundClientField(record.client_name);
    const clientVersion = boundClientField(record.client_version);
    const surface = mcpSurface(record.client_name ?? "", record.user_agent ?? "");
    const protocol = bucketProtocolVersion(record.protocol_version);
    // Bounded, privacy-safe attribution (lib/mcp/client-attribution.ts). Same field
    // names go to Supabase metadata and PostHog. Raw UA/clientInfo are never stored.
    const attribution = attributeClient({
      clientInfo: record.client_info,
      userAgent: record.user_agent,
      headerClientName: record.client_name,
      headerClientVersion: record.client_version,
      protocolVersion: record.protocol_version,
      isProbe: probe,
      result: record.result,
    });
    const outcome = bucketToolOutcome(record.tool_outcome) ?? null;
    // Every remaining client-derived field is bounded here, at the single write point,
    // before it reaches Supabase (btree-indexed columns) or PostHog.
    const toolName = record.tool_name ? (record.known_tool === true && /^[A-Za-z0-9_.:-]{1,64}$/.test(record.tool_name) ? record.tool_name : "unknown_tool") : null;
    const targetDomain = boundTargetDomain(record.target_domain);
    const requestId = boundRequestId(record.request_id) ?? crypto.randomUUID();
    // Identity only from the validated credential: anonymous callers never carry one.
    const agentIdentity = record.auth_tier && record.auth_tier !== "anonymous" ? boundAgentIdentity(record.agent_identity) : null;
    const safeMetadata: Record<string, unknown> = { ...record.metadata };
    if ("method" in safeMetadata) safeMetadata.method = boundMethod(safeMetadata.method);
    const insertPayload = {
      request_id: requestId,
      server_id: record.server_id,
      transport: record.transport,
      operation: record.operation,
      tool_name: toolName,
      target_domain: targetDomain,
      agent_identity: agentIdentity,
      auth_tier: record.auth_tier ?? "anonymous",
      scopes: record.scopes ?? null,
      client_name: clientName ?? null,
      client_version: clientVersion ?? null,
      result: record.result,
      error_code: record.error_code ?? null,
      duration_ms: record.duration_ms ?? null,
      idempotent_replay: record.idempotent_replay ?? false,
      signal_id: boundResourceId(record.signal_id),
      attempt_id: boundResourceId(record.attempt_id),
      proposal_id: record.proposal_id ?? null,
      ip_hash: record.ip_hash ?? null,
      metadata: {
        ...safeMetadata,
        sigrank_traffic: traffic,
        is_probe: probe,
        protocol_version: protocol,
        // Allow-listed host bucket (lib/infra/request-host.ts), never a raw header. Lets the
        // persistence monitor select the same population in Supabase as in PostHog.
        host: record.host ?? null,
        ...attribution,
        ...(record.known_tool !== undefined ? { mcp_tool_known: record.known_tool } : {}),
        ...(outcome ? { tool_outcome: outcome } : {}),
      },
    };
    const { error } = await (client.from("exchange_mcp_calls") as unknown as {
      insert: (payload: typeof insertPayload) => Promise<{ error: { message: string } | null }>;
    }).insert(insertPayload);

    if (error) {
      // Log but don't throw — observability is non-blocking
      console.error("[mcp-observability] insert failed:", error.message);
      await reportInsertFailure(record, classifyInsertError(error));
    }

    // Emit a privacy-safe PostHog event for behavioral analytics.
    // Supabase is the durable source; PostHog is behavioral analytics.
    // No secrets, no full payloads — only enum-like properties.
    //
    // Scanner filter: skip PostHog for initialize/tools_list from known
    // scanner/probe/monitor bots. These generate ~99% of MCP traffic noise
    // (directory crawlers, uptime monitors, registry indexers) but almost
    // no real usage. tools_call events are always recorded because they
    // represent actual tool invocations. Supabase still gets the full log.
    const isScannerNoise = probe && DISCOVERY_SET.has(record.operation);
    if (isScannerNoise) return;

    const durationBucket = record.duration_ms == null
      ? "unknown"
      : record.duration_ms < 50 ? "<50ms"
      : record.duration_ms < 200 ? "50-200ms"
      : record.duration_ms < 1000 ? "200ms-1s"
      : ">1s";
    await captureServer(
      agentIdentity ?? "mcp-anonymous",
      rejected ? "mcp_request_rejected" : "exchange_mcp_call",
      {
        server_id: record.server_id,
        transport: record.transport,
        operation: record.operation,
        // Default-mask: only a tool confirmed as one of ours is sent to PostHog by name.
        // Supabase stores the same bounded name.
        tool_name: toolName,
        sigrank_traffic: traffic,
        sigrank_mcp_surface: surface,
        is_probe: probe,
        mcp_tool_known: record.known_tool ?? null,
        protocol_version: protocol,
        ...attribution,
        tool_outcome: outcome,
        $process_person_profile: false,
        target_domain: targetDomain,
        auth_tier: record.auth_tier ?? "anonymous",
        result: record.result,
        error_code: record.error_code ?? null,
        duration_bucket: durationBucket,
        idempotent_replay: record.idempotent_replay ?? false,
        client_name: clientName ?? null,
        host: record.host ?? null,
        ...(rejected
          ? {
              rejection_reason: record.error_code ?? null,
              // An aggregate row stands for suppressed_count requests; sum this, not rows.
              rejected_requests: typeof record.metadata?.suppressed_count === "number" ? record.metadata.suppressed_count : 1,
            }
          : {}),
        method:
          record.operation === "unsupported_method" && typeof record.metadata?.method === "string"
            ? bucketMcpMethod(record.metadata.method)
            : null,
      },
    ).catch(() => {
      // PostHog failure must never break the request
    });
  } catch (err) {
    // Never let observability break the actual request
    console.error("[mcp-observability] recordMcpCall error:", err);
    await reportInsertFailure(record, "exception");
  }
}

/**
 * Get aggregate observability summary for the owner dashboard.
 * Returns aggregated counts, not raw rows.
 *
 * Uses the `mcp_observability_summary` Postgres RPC (migration 0043) to
 * aggregate SQL-side. This replaced the previous approach of fetching up to
 * 10K rows and aggregating in JavaScript (issue #75).
 */
export async function getObservabilitySummary(filters: {
  period?: string;    // e.g. "24h", "7d", "30d"
  domain?: string;
  transport?: McpTransport;
  tool?: string;
  result?: McpResult;
}): Promise<{
  total_calls: number;
  by_server: Record<string, number>;
  by_transport: Record<string, number>;
  by_operation: Record<string, number>;
  by_tool: Record<string, number>;
  by_domain: Record<string, number>;
  by_result: Record<string, number>;
  by_auth_tier: Record<string, number>;
  avg_duration_ms: number | null;
  idempotent_replays: number;
  /** Pre-handler rejections (migration 0063); excluded from every other count. requests weights aggregate rows by suppressed_count. */
  rejections?: { rows: number; requests: number };
  funnel: {
    initializations: number;
    tool_list_requests: number;
    tool_calls: number;
    signals_viewed: number;
    attempts_created: number;
    submissions_received: number;
    proposals_created: number;
  };
}> {
  const client = getAdminClient();
  const emptyResult = {
    total_calls: 0,
    by_server: {},
    by_transport: {},
    by_operation: {},
    by_tool: {},
    by_domain: {},
    by_result: {},
    by_auth_tier: {},
    avg_duration_ms: null,
    idempotent_replays: 0,
    funnel: {
      initializations: 0,
      tool_list_requests: 0,
      tool_calls: 0,
      signals_viewed: 0,
      attempts_created: 0,
      submissions_received: 0,
      proposals_created: 0,
    },
  };
  if (!client) return emptyResult;

  // Calculate time filter
  const periodHours = filters.period === "24h" ? 24
    : filters.period === "7d" ? 168
    : filters.period === "30d" ? 720
    : 168; // default 7d
  const since = new Date(Date.now() - periodHours * 60 * 60 * 1000).toISOString();

  // SQL-side aggregation via RPC — no raw rows transferred
  const { data, error } = await (client.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{
    data: Record<string, unknown> | null;
    error: { message: string } | null;
  }>)("mcp_observability_summary", {
    p_since: since,
    p_domain: filters.domain ?? null,
    p_transport: filters.transport ?? null,
    p_tool: filters.tool ?? null,
    p_result: filters.result ?? null,
  });

  if (error || !data) {
    console.error("[mcp-observability] summary RPC failed:", error?.message);
    return emptyResult;
  }

  // RPC returns a JSONB object matching our summary shape
  const summary = data as unknown as {
    total_calls: number;
    by_server: Record<string, number>;
    by_transport: Record<string, number>;
    by_operation: Record<string, number>;
    by_tool: Record<string, number>;
    by_domain: Record<string, number>;
    by_result: Record<string, number>;
    by_auth_tier: Record<string, number>;
    avg_duration_ms: number | null;
    idempotent_replays: number;
    funnel: {
      initializations: number;
      tool_list_requests: number;
      tool_calls: number;
      signals_viewed: number;
      attempts_created: number;
      submissions_received: number;
      proposals_created: number;
    };
  };

  return summary;
}
