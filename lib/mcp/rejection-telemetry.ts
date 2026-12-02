/**
 * lib/mcp/rejection-telemetry.ts: bounded, privacy-filtered rows for MCP
 * requests rejected BEFORE normal call recording (origin 403, rate limit 429,
 * malformed body 400, timeouts).
 *
 * Stored fields only: time (DB default), server_id, route, HTTP status,
 * rejection reason (error_code), keyed ip_hash, protocol-header bucket, host,
 * client_name. Never the raw IP, user agent, body, or credentials.
 *
 * Bounding: a flood must not flood Supabase. Per (server, reason) key, per
 * 60 s window per instance, at most DETAIL_PER_KEY detailed rows are written
 * and at most DETAIL_GLOBAL across all keys, and at most DETAIL_HOURLY per hour. Everything past that is only
 * counted in memory; when the next window starts, one aggregate row
 * (metadata.aggregate = true, suppressed_count = n) is written for that key.
 * Counts held by an instance that is recycled before the window rolls are
 * lost (best effort, by design).
 *
 * IMPORTANT, these bounds are PER SERVERLESS INSTANCE (module memory, reset on
 * cold start), not global. With N concurrent instances the worst case is
 * N x DETAIL_HOURLY rows/hour (about 600 B/row incl. indexes). The global
 * backstop is the daily retention job's row ceiling (migration 0062), which
 * runs once a day, so a sustained flood can exceed the ceiling between runs.
 * A single attacker can also exhaust a shared (server, reason) budget, after
 * which legitimate rejections of that kind are only counted in the aggregate
 * row (which carries no ip_hash). Rejection rows are labelled
 * sigrank_traffic = 'rejected' and are exported as the PostHog event
 * `mcp_request_rejected`, never as `exchange_mcp_call`; they do not count as
 * calls or adoption. An aggregate row stands for suppressed_count requests.
 * Rejection rows deliberately carry no User-Agent/clientInfo attribution
 * (attribution_confidence 'none'): these requests are rejected before parsing,
 * and the raw UA is never stored. Mapping note: body_timeout / handler_timeout rows use result 'error' under
 * operation 'invalid_request' (the existing CHECK values); error_code carries
 * the real reason. unsupported_protocol is defined for the routes but not yet
 * emitted by them.
 *
 * Rows use operation 'invalid_request' (valid under the existing CHECK) and
 * result denied | rate_limited | invalid_request, so this works before the
 * retention migration. Only server_id 'analyst' needs the migration.
 */

import { recordMcpCall, hashIp, type McpOperation, type McpResult, type McpServerId } from "@/lib/exchange/mcp-observability";
import { requestHost } from "@/lib/infra/request-host";
import { trustedClientIp } from "@/lib/mcp/untrusted";

export type McpRejectionReason =
  | "origin_forbidden"
  | "rate_limited"
  | "parse_error"
  | "invalid_request"
  | "unsupported_protocol"
  | "body_timeout"
  | "handler_timeout"
  | "payload_too_large"
  | "batch_too_large"
  | "missing_tool_name"
  | "internal_error"
  | "sdk_rejected";

const WINDOW_MS = 60_000;
export const DETAIL_PER_KEY = 5;
export const DETAIL_GLOBAL = 20;
export const DETAIL_HOURLY = 200;

interface Bucket { start: number; detailed: number; suppressed: number; route: string; status: number; server: McpServerId; reason: McpRejectionReason; errorCode: string; operation: McpOperation; method?: string }

const buckets = new Map<string, Bucket>();
let globalWindow = { start: 0, detailed: 0 };
let hourWindow = { start: 0, detailed: 0 };

export function resetRejectionBudget(): void {
  buckets.clear();
  globalWindow = { start: 0, detailed: 0 };
  hourWindow = { start: 0, detailed: 0 };
}

const RESULT_FOR: Record<McpRejectionReason, McpResult> = {
  origin_forbidden: "denied",
  rate_limited: "rate_limited",
  parse_error: "invalid_request",
  invalid_request: "invalid_request",
  unsupported_protocol: "invalid_request",
  body_timeout: "error",
  handler_timeout: "error",
  payload_too_large: "invalid_request",
  batch_too_large: "invalid_request",
  missing_tool_name: "invalid_request",
  internal_error: "error",
  sdk_rejected: "invalid_request",
};

/** error_code / method values come from closed sets in the routes; clip and charset-restrict anyway. */
const safeCode = (v: string | undefined, fallback: string): string => {
  const c = (v ?? "").slice(0, 64);
  return /^[a-z0-9_./-]+$/i.test(c) ? c : fallback;
};

export interface McpRejection {
  req: Request;
  server: McpServerId;
  /** Route path, e.g. "/api/mcp". */
  route: string;
  status: number;
  reason: McpRejectionReason;
  /** Dashboard error_code for this rejection (closed set from the route); defaults to the reason. */
  errorCode?: string;
  /** Dashboard operation; defaults to invalid_request. */
  operation?: McpOperation;
  /** Override the result bucket (defaults by reason). */
  result?: McpResult;
  /** Unsupported-method name (bounded); stored as metadata.method. */
  method?: string;
  /** Raw client name header, if the caller has it; recordMcpCall clips and charset-restricts it before storing. */
  clientName?: string;
}

/** Never throws; safe to await on a rejection path (at most ~1 insert). */
export async function recordMcpRejection(r: McpRejection): Promise<void> {
  try {
    const now = Date.now();
    const errorCode = safeCode(r.errorCode, r.reason);
    const operation: McpOperation = r.operation ?? "invalid_request";
    const method = r.method ? safeCode(r.method, "other") : undefined;
    const key = `${r.server}|${r.reason}|${errorCode}|${operation}`;
    let b = buckets.get(key);
    let rollup: Bucket | null = null;
    if (!b || now - b.start >= WINDOW_MS) {
      if (b && b.suppressed > 0) rollup = b;
      b = { start: now, detailed: 0, suppressed: 0, route: r.route, status: r.status, server: r.server, reason: r.reason, errorCode, operation, method };
      buckets.set(key, b);
    }
    if (now - globalWindow.start >= WINDOW_MS) globalWindow = { start: now, detailed: 0 };
    if (now - hourWindow.start >= 3_600_000) hourWindow = { start: now, detailed: 0 };

    const common = (route: string, status: number, reason: McpRejectionReason, code: string, op: McpOperation, m?: string) => ({
      server_id: r.server,
      transport: "remote_mcp" as const,
      operation: op,
      result: r.result ?? RESULT_FOR[reason],
      error_code: code,
      auth_tier: "anonymous" as const,
      host: requestHost(r.req),
      metadata: { rejection: true, route, http_status: status, ...(m ? { method: m } : {}) },
    });

    if (rollup) {
      const base = common(rollup.route, rollup.status, rollup.reason, rollup.errorCode, rollup.operation, rollup.method);
      await recordMcpCall({ ...base, metadata: { ...base.metadata, aggregate: true, suppressed_count: rollup.suppressed, window_ms: WINDOW_MS } });
    }

    if (b.detailed >= DETAIL_PER_KEY || globalWindow.detailed >= DETAIL_GLOBAL || hourWindow.detailed >= DETAIL_HOURLY) {
      b.suppressed += 1;
      return;
    }
    b.detailed += 1;
    globalWindow.detailed += 1;
    hourWindow.detailed += 1;

    await recordMcpCall({
      ...common(r.route, r.status, r.reason, errorCode, operation, method),
      // Same platform-trusted client IP the rate limiter uses (not the first raw x-forwarded-for entry).
      ip_hash: ((ip) => (ip === "unknown" ? undefined : hashIp(ip)))(trustedClientIp(r.req.headers)),
      protocol_version: r.req.headers.get("mcp-protocol-version") ?? undefined,
      client_name: r.clientName,
    });
  } catch {
    // observability must never break the request
  }
}

