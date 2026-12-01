/**
 * lib/exchange/mcp-persistence-monitor.ts — pure decision logic for MCP
 * persistence-integrity monitoring (Supabase exchange_mcp_calls vs PostHog
 * exchange_mcp_call events).
 *
 * No I/O here. The cron route gathers per-window counts and incident state,
 * calls `decide`, and acts on the result.
 *
 * Population rule: PostHog skips initialize/tools_list from probe traffic
 * (see isScannerNoise in recordMcpCall). `supabase` counts MUST be taken with
 * the same filter (not (is_probe AND operation in (initialize, tools_list))).
 *
 * Alert only on evidence, never on a zero alone:
 *   - posthog_divergence: PostHog shows >= minVolume comparable events and
 *     Supabase holds < (1 - divergencePct/100) of them.
 *   - insert_failures: >= minInsertFailures `mcp_persistence_insert_failed`
 *     events and failure rate >= failureRatePct.
 *   - baseline_drop (degraded, no PostHog reader): Supabase fell below the
 *     recent baseline; needs more consecutive windows.
 *   - supabase_unreachable: the Supabase count query failed while PostHog
 *     shows >= minVolume events (fail open to alert).
 */

export interface MonitorConfig {
  /** Minimum comparable PostHog events (or baseline rows) for a window to count as "expected activity". */
  minVolume: number;
  /** Supabase must hold at least (100 - divergencePct)% of the PostHog count. */
  divergencePct: number;
  /** Bad windows required in a row before alerting (evidence = posthog/failures/unreachable). */
  consecutiveWindows: number;
  /** Bad windows required when only the weaker baseline evidence is available. */
  baselineConsecutiveWindows: number;
  /** Insert-failure events needed in a window to count as explicit evidence. */
  minInsertFailures: number;
  /** failures / (failures + supabase rows) must reach this percentage. */
  failureRatePct: number;
  /** OK windows in a row needed to close an open incident. */
  recoveryWindows: number;
  /** Fallback dedup bucket (hours) used when incident state is unavailable. */
  fallbackDedupHours: number;
  /** Windows end at least this many minutes before now (PostHog ingestion lag). */
  lagMinutes: number;
  windowMinutes: number;
}

export const DEFAULT_CONFIG: MonitorConfig = {
  minVolume: 30,
  divergencePct: 50,
  consecutiveWindows: 2,
  baselineConsecutiveWindows: 3,
  minInsertFailures: 5,
  failureRatePct: 10,
  recoveryWindows: 2,
  fallbackDedupHours: 12,
  lagMinutes: 120,
  windowMinutes: 60,
};

/** Counts for one server over one window. null = that source could not be read. */
export interface WindowSample {
  startMs: number;
  endMs: number;
  /** Comparable PostHog exchange_mcp_call events. */
  posthog: number | null;
  /** Supabase rows filtered to the same population as PostHog. */
  supabase: number | null;
  /** PostHog mcp_persistence_insert_failed events. */
  insertFailures: number | null;
  /** Median Supabase count of earlier healthy windows (degraded mode only). */
  baseline?: number | null;
}

export type EvidenceKind =
  | "posthog_divergence"
  | "insert_failures"
  | "baseline_drop"
  | "supabase_unreachable";

export type WindowStatus = "ok" | "inactive" | "unknown" | "bad";

export interface WindowVerdict {
  status: WindowStatus;
  evidence: EvidenceKind[];
}

export function evaluateWindow(w: WindowSample, cfg: MonitorConfig = DEFAULT_CONFIG): WindowVerdict {
  const evidence: EvidenceKind[] = [];
  const keep = 1 - cfg.divergencePct / 100;
  const failures = w.insertFailures ?? 0;

  if (w.supabase === null) {
    // Cannot read Supabase: alert only if activity is evidenced elsewhere.
    if ((w.posthog ?? 0) >= cfg.minVolume || failures >= cfg.minInsertFailures) {
      return { status: "bad", evidence: ["supabase_unreachable"] };
    }
    return { status: "unknown", evidence: [] };
  }

  if (failures >= cfg.minInsertFailures) {
    const rate = (failures / (failures + w.supabase)) * 100;
    if (rate >= cfg.failureRatePct) evidence.push("insert_failures");
  }
  if (w.posthog !== null && w.posthog >= cfg.minVolume && w.supabase < w.posthog * keep) {
    evidence.push("posthog_divergence");
  }
  if (evidence.length) return { status: "bad", evidence };

  if (w.posthog === null) {
    // Degraded: no PostHog reader. Only a drop below a real baseline counts.
    if (w.baseline != null && w.baseline >= cfg.minVolume) {
      return w.supabase < w.baseline * keep
        ? { status: "bad", evidence: ["baseline_drop"] }
        : { status: "ok", evidence: [] };
    }
    return { status: w.supabase >= cfg.minVolume ? "ok" : "inactive", evidence: [] };
  }

  if (w.posthog < cfg.minVolume && w.supabase < cfg.minVolume) return { status: "inactive", evidence: [] };
  return { status: "ok", evidence: [] };
}

/** Trailing run of bad windows; inactive/unknown windows are skipped, an ok window ends the run. */
export function trailingBadRun(verdicts: WindowVerdict[]): { count: number; evidence: EvidenceKind[] } {
  let count = 0;
  const evidence = new Set<EvidenceKind>();
  for (let i = verdicts.length - 1; i >= 0; i--) {
    const v = verdicts[i];
    if (v.status === "ok") break;
    if (v.status === "bad") {
      count++;
      v.evidence.forEach((e) => evidence.add(e));
    }
  }
  return { count, evidence: [...evidence] };
}

/** Trailing run of ok windows (inactive/unknown skipped; a bad window ends the run). */
export function trailingOkRun(verdicts: WindowVerdict[]): number {
  let count = 0;
  for (let i = verdicts.length - 1; i >= 0; i--) {
    const v = verdicts[i];
    if (v.status === "bad") break;
    if (v.status === "ok") count++;
  }
  return count;
}

export interface IncidentState {
  open: boolean;
  incidentKey: string | null;
  openedAtMs: number | null;
  lastAlertAtMs: number | null;
}

/** "unavailable" = state store unreadable (e.g. Supabase down, migration not applied). */
export type StateInput = IncidentState | "unavailable";

export type Decision =
  | { action: "none"; reason: string; verdicts: WindowVerdict[] }
  | {
      action: "alert";
      reason: string;
      incidentKey: string;
      /** Deterministic key for provider-side idempotency (survives state loss). */
      alertKey: string;
      evidence: EvidenceKind[];
      badWindows: number;
      verdicts: WindowVerdict[];
    }
  | { action: "recover"; reason: string; incidentKey: string; verdicts: WindowVerdict[] };

export function fallbackBucket(nowMs: number, cfg: MonitorConfig = DEFAULT_CONFIG): number {
  return Math.floor(nowMs / (cfg.fallbackDedupHours * 3_600_000));
}

export function decide(input: {
  serverId: string;
  windows: WindowSample[]; // oldest -> newest, all ending >= lagMinutes before nowMs
  state: StateInput;
  nowMs: number;
  config?: MonitorConfig;
}): Decision {
  const cfg = input.config ?? DEFAULT_CONFIG;
  const { serverId, nowMs, state } = input;
  const verdicts = input.windows.map((w) => evaluateWindow(w, cfg));
  const bad = trailingBadRun(verdicts);
  const weakOnly = bad.evidence.length > 0 && bad.evidence.every((e) => e === "baseline_drop");
  const needed = weakOnly ? cfg.baselineConsecutiveWindows : cfg.consecutiveWindows;
  const triggered = bad.count >= needed;

  if (state !== "unavailable" && state.open) {
    if (!triggered && trailingOkRun(verdicts) >= cfg.recoveryWindows) {
      return { action: "recover", reason: "persistence_restored", incidentKey: state.incidentKey ?? `${serverId}:unknown`, verdicts };
    }
    return { action: "none", reason: triggered ? "incident_already_open" : "incident_open_awaiting_recovery", verdicts };
  }

  if (!triggered) return { action: "none", reason: bad.count ? "bad_windows_below_threshold" : "healthy_or_inactive", verdicts };

  const latest = input.windows[input.windows.length - 1];
  const incidentKey =
    state === "unavailable"
      ? `${serverId}:fb${fallbackBucket(nowMs, cfg)}`
      : `${serverId}:${latest.startMs}`;
  return {
    action: "alert",
    reason: state === "unavailable" ? "state_unavailable_fallback_dedup" : "new_incident",
    incidentKey,
    alertKey: `mcp-persist-${serverId}-${fallbackBucket(nowMs, cfg)}`,
    evidence: bad.evidence,
    badWindows: bad.count,
    verdicts,
  };
}

/** Complete hourly windows ending at or before (now - lag), newest last. */
export function windowBounds(nowMs: number, count: number, cfg: MonitorConfig = DEFAULT_CONFIG): Array<{ startMs: number; endMs: number }> {
  const size = cfg.windowMinutes * 60_000;
  const latestEnd = Math.floor((nowMs - cfg.lagMinutes * 60_000) / size) * size;
  return Array.from({ length: count }, (_, i) => {
    const endMs = latestEnd - (count - 1 - i) * size;
    return { startMs: endMs - size, endMs };
  });
}

export function configFromEnv(env: Record<string, string | undefined>): MonitorConfig {
  const num = (k: string, d: number) => {
    const n = Number(env[k]);
    return env[k] !== undefined && env[k] !== "" && Number.isFinite(n) && n >= 0 ? n : d;
  };
  const d = DEFAULT_CONFIG;
  return {
    minVolume: num("MCP_PERSIST_MIN_VOLUME", d.minVolume),
    divergencePct: Math.min(100, num("MCP_PERSIST_DIVERGENCE_PCT", d.divergencePct)),
    consecutiveWindows: Math.max(1, num("MCP_PERSIST_CONSECUTIVE_WINDOWS", d.consecutiveWindows)),
    baselineConsecutiveWindows: Math.max(1, num("MCP_PERSIST_BASELINE_CONSECUTIVE_WINDOWS", d.baselineConsecutiveWindows)),
    minInsertFailures: Math.max(1, num("MCP_PERSIST_MIN_INSERT_FAILURES", d.minInsertFailures)),
    failureRatePct: num("MCP_PERSIST_FAILURE_RATE_PCT", d.failureRatePct),
    recoveryWindows: Math.max(1, num("MCP_PERSIST_RECOVERY_WINDOWS", d.recoveryWindows)),
    fallbackDedupHours: Math.max(1, num("MCP_PERSIST_FALLBACK_DEDUP_HOURS", d.fallbackDedupHours)),
    lagMinutes: num("MCP_PERSIST_LAG_MINUTES", d.lagMinutes),
    windowMinutes: d.windowMinutes,
  };
}
