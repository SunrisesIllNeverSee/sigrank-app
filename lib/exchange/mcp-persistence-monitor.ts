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
 * Volume reality (Nov 2026): after PostHog drops probe initialize/tools_list
 * and most initialize/tools_list are classified probe, NON-probe PostHog volume
 * per server can be only ~4-10 events/hour, with zero-traffic nights. Hourly
 * windows with a 30-event floor are therefore blind. The monitor takes HOURLY
 * counts and evaluates ROLLING windows over two scales (shortHours, default 6,
 * and longHours, default 24), each with its own volume floor, stepping hourly.
 * The Nov 12-16 pattern (Supabase 0 rows, PostHog complete) alerts about
 * 7-8 hours after onset at 6 events/hour (2h ingestion lag + ~4h for the
 * Supabase share of the 6h window to drop below half + 1 confirming window +
 * the hourly cron), well inside 12 hours, while a 0-traffic night (PostHog 0)
 * stays "inactive".
 *
 * TWO SEVERITIES (correction round 2026-12-02):
 *   - SEVERE alert: posthog_divergence (Supabase holds < 50% of PostHog),
 *     insert_failures, supabase_unreachable or baseline_drop, sustained for
 *     consecutiveWindows rolling windows on either scale. Unchanged behaviour.
 *   - WARNING: partial_loss, a sustained shortfall the severe rule cannot see:
 *     on the LONG (24h) scale only, Supabase holds < (100 - warnDivergencePct)%
 *     of PostHog AND at least warnMinMissing events are missing, AND events are
 *     still missing in the window's most recent shortHours (so the residue of a
 *     loss that has already stopped never warns or holds an incident open), for
 *     warnConsecutiveWindows windows in a row. An open warning escalates to a
 *     severe alert as soon as the severe rule fires.
 *   Calibration (read-only, Nov 8 - Dec 1 2026): on all 40 healthy server-days,
 *   PostHog and Supabase tools_call counts were identical (0 missing), and the
 *   post-deploy hourly population matched exactly in 14/14 server-hours. The two
 *   partial-loss days of the Nov 12-16 incident were 7.6% and 9.6% short (9 and 10
 *   events) and never crossed 50%, so a 50%-only rule would have missed them;
 *   5% plus >= 3 missing events over 24h is well above the observed 0 noise.
 *   Full justification: remediation/corrections/THRESHOLDS.md.
 *
 * Alert only on evidence, never on a zero alone (inactivity and ingestion-lag
 * safeguards apply to both severities: volume floors, "inactive" windows, and
 * windows ending lagMinutes before now):
 *   - posthog_divergence: PostHog shows >= the scale's volume floor of comparable
 *     events and Supabase holds < (1 - divergencePct/100) of them.
 *   - partial_loss (warning only): see above.
 *   - insert_failures: >= minInsertFailures `mcp_persistence_insert_failed`
 *     events and failure rate >= failureRatePct.
 *   - baseline_drop (degraded, no PostHog reader): Supabase fell below the
 *     recent baseline; needs more consecutive windows.
 *   - supabase_unreachable: >= unreachableHours of Supabase counts in a rolling
 *     window failed while PostHog shows >= the volume floor (fail open to alert).
 */

export interface MonitorConfig {
  /** Comparable PostHog events (or baseline rows) a SHORT-scale rolling window needs to count as "expected activity". */
  minVolume: number;
  /** Same for the LONG-scale rolling window (catches servers too quiet for the short scale). */
  longMinVolume: number;
  /** Short rolling window length, in hourly samples. */
  shortHours: number;
  /** Long rolling window length, in hourly samples. */
  longHours: number;
  /** Supabase must hold at least (100 - divergencePct)% of the PostHog count. */
  divergencePct: number;
  /** Warning tier: Supabase may hold at most (100 - warnDivergencePct)% of PostHog before a long window counts as partial loss. */
  warnDivergencePct: number;
  /** Warning tier: minimum missing events (PostHog - Supabase) in a long window, so small numbers never warn. */
  warnMinMissing: number;
  /** Warning tier: long-scale partial-loss windows required in a row. */
  warnConsecutiveWindows: number;
  /** Bad rolling windows required in a row before alerting (evidence = posthog/failures/unreachable). */
  consecutiveWindows: number;
  /** Bad rolling windows required when only the weaker baseline evidence is available. */
  baselineConsecutiveWindows: number;
  /** Insert-failure events needed in a rolling window to count as explicit evidence (events are sampled per instance, so this is a lower bound on failures). */
  minInsertFailures: number;
  /** failures / (failures + supabase rows) must reach this percentage. */
  failureRatePct: number;
  /** OK windows in a row needed to close an open incident. */
  recoveryWindows: number;
  /** Consecutive non-bad short windows after which an open incident with no further evidence is closed as stale. */
  staleCloseWindows: number;
  /** Re-notify an incident that is still bad this many hours after the last alert. */
  renotifyHours: number;
  /** Hours of unreadable Supabase counts inside a rolling window before it counts as unreachable (fewer are ignored). */
  unreachableHours: number;
  /** Fallback dedup bucket (hours) used when incident state is unavailable. */
  fallbackDedupHours: number;
  /** Windows end at least this many minutes before now (PostHog ingestion lag). */
  lagMinutes: number;
  /** Granularity of the hourly samples. */
  windowMinutes: number;
}

export const DEFAULT_CONFIG: MonitorConfig = {
  minVolume: 20,
  longMinVolume: 40,
  shortHours: 6,
  longHours: 24,
  divergencePct: 50,
  warnDivergencePct: 5,
  warnMinMissing: 3,
  warnConsecutiveWindows: 3,
  consecutiveWindows: 2,
  baselineConsecutiveWindows: 3,
  minInsertFailures: 5,
  failureRatePct: 10,
  recoveryWindows: 2,
  staleCloseWindows: 24,
  renotifyHours: 24,
  unreachableHours: 2,
  fallbackDedupHours: 12,
  lagMinutes: 120,
  windowMinutes: 60,
};

/** Number of hourly samples the checker must provide for every rule in `decide` to be evaluable. */
export function requiredHours(cfg: MonitorConfig = DEFAULT_CONFIG): number {
  const streak = Math.max(cfg.consecutiveWindows, cfg.baselineConsecutiveWindows, cfg.recoveryWindows, cfg.warnConsecutiveWindows);
  return Math.max(cfg.longHours + streak, cfg.shortHours + cfg.staleCloseWindows);
}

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
  | "supabase_unreachable"
  | "partial_loss";

export type Severity = "warning" | "severe";

/** "warn" = partial loss only (warning tier); "bad" = severe evidence. */
export type WindowStatus = "ok" | "inactive" | "unknown" | "warn" | "bad";

export interface WindowVerdict {
  status: WindowStatus;
  evidence: EvidenceKind[];
}

export function evaluateWindow(
  w: WindowSample,
  cfg: MonitorConfig = DEFAULT_CONFIG,
  minVolume: number = cfg.minVolume,
  /** Evaluate the warning tier (long scale only). */
  warnTier = false,
): WindowVerdict {
  const evidence: EvidenceKind[] = [];
  const keep = 1 - cfg.divergencePct / 100;
  const failures = w.insertFailures ?? 0;

  if (w.supabase === null) {
    // Cannot read Supabase: alert only if activity is evidenced elsewhere.
    if ((w.posthog ?? 0) >= minVolume || failures >= cfg.minInsertFailures) {
      return { status: "bad", evidence: ["supabase_unreachable"] };
    }
    return { status: "unknown", evidence: [] };
  }

  if (failures >= cfg.minInsertFailures) {
    const rate = (failures / (failures + w.supabase)) * 100;
    if (rate >= cfg.failureRatePct) evidence.push("insert_failures");
  }
  if (w.posthog !== null && w.posthog >= minVolume && w.supabase < w.posthog * keep) {
    evidence.push("posthog_divergence");
  }
  if (evidence.length) return { status: "bad", evidence };

  if (
    warnTier && w.posthog !== null && w.posthog >= minVolume &&
    w.posthog - w.supabase >= cfg.warnMinMissing &&
    w.supabase < w.posthog * (1 - cfg.warnDivergencePct / 100)
  ) {
    return { status: "warn", evidence: ["partial_loss"] };
  }

  if (w.posthog === null) {
    // Degraded: no PostHog reader. Only a drop below a real baseline counts.
    if (w.baseline != null && w.baseline >= minVolume) {
      return w.supabase < w.baseline * keep
        ? { status: "bad", evidence: ["baseline_drop"] }
        : { status: "ok", evidence: [] };
    }
    return { status: w.supabase >= minVolume ? "ok" : "inactive", evidence: [] };
  }

  if (w.posthog < minVolume && w.supabase < minVolume) return { status: "inactive", evidence: [] };
  return { status: "ok", evidence: [] };
}

/** Trailing run of bad windows; inactive/unknown/warn windows are skipped, an ok window ends the run. */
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

/** Trailing run of loss windows (warn or bad); inactive/unknown skipped, an ok window ends the run. */
export function trailingLossRun(verdicts: WindowVerdict[]): number {
  let count = 0;
  for (let i = verdicts.length - 1; i >= 0; i--) {
    const v = verdicts[i];
    if (v.status === "ok") break;
    if (v.status === "bad" || v.status === "warn") count++;
  }
  return count;
}

/** Trailing run of ok windows (inactive/unknown skipped; a bad or warn window ends the run). */
export function trailingOkRun(verdicts: WindowVerdict[]): number {
  let count = 0;
  for (let i = verdicts.length - 1; i >= 0; i--) {
    const v = verdicts[i];
    if (v.status === "bad" || v.status === "warn") break;
    if (v.status === "ok") count++;
  }
  return count;
}

export interface IncidentState {
  open: boolean;
  incidentKey: string | null;
  openedAtMs: number | null;
  lastAlertAtMs: number | null;
  /** Severity last alerted for the open incident (null/undefined = severe, pre-0061-severity rows). */
  severity?: Severity | null;
}

/** "unavailable" = state store unreadable (e.g. Supabase down, migration not applied). */
export type StateInput = IncidentState | "unavailable";

export type Decision =
  | { action: "none"; reason: string; verdicts: WindowVerdict[] }
  | {
      action: "alert";
      reason: string;
      incidentKey: string;
      /** Incident-scoped key for provider-side idempotency (survives state loss; never shared across incidents). */
      alertKey: string;
      severity: Severity;
      evidence: EvidenceKind[];
      badWindows: number;
      verdicts: WindowVerdict[];
    }
  | { action: "recover"; reason: string; incidentKey: string; alertKey: string; verdicts: WindowVerdict[] };

export function fallbackBucket(nowMs: number, cfg: MonitorConfig = DEFAULT_CONFIG): number {
  return Math.floor(nowMs / (cfg.fallbackDedupHours * 3_600_000));
}

/**
 * Roll hourly samples (oldest -> newest) into overlapping windows of `hours`
 * samples, one per ending hour. Hours whose Supabase count could not be read
 * are skipped in both sums (so a single failed query never looks like
 * divergence); a window with >= cfg.unreachableHours unreadable hours has
 * supabase = null. PostHog null (reader unconfigured/failed) stays null.
 */
export function rollup(hourly: WindowSample[], hours: number, cfg: MonitorConfig = DEFAULT_CONFIG): WindowSample[] {
  const out: WindowSample[] = [];
  for (let end = hours - 1; end < hourly.length; end++) {
    const slice = hourly.slice(end - hours + 1, end + 1);
    const unknown = slice.filter((h) => h.supabase === null).length;
    const supabaseNull = unknown >= cfg.unreachableHours;
    const used = supabaseNull ? slice : slice.filter((h) => h.supabase !== null);
    const sum = (f: (h: WindowSample) => number | null): number | null => {
      let t = 0;
      for (const h of used) {
        const v = f(h);
        if (v === null) return null;
        t += v;
      }
      return t;
    };
    const baseline = slice[slice.length - 1].baseline;
    out.push({
      startMs: slice[0].startMs,
      endMs: slice[slice.length - 1].endMs,
      posthog: sum((h) => h.posthog),
      supabase: supabaseNull ? null : sum((h) => h.supabase),
      insertFailures: sum((h) => h.insertFailures),
      baseline: baseline == null ? baseline : baseline * used.length,
    });
  }
  return out;
}

interface ScaleResult {
  verdicts: WindowVerdict[];
  triggered: boolean;
  /** Warning tier (long scale only): trailing loss run reached warnConsecutiveWindows. */
  warned: boolean;
  lossCount: number;
  badCount: number;
  evidence: EvidenceKind[];
  okRun: number;
  nonBadRun: number;
}

/** PostHog minus Supabase over the `hours` samples ending at index `end` (unreadable hours skipped); null without PostHog. */
export function missingAt(hourly: WindowSample[], end: number, hours: number): number | null {
  let missing = 0;
  for (let i = Math.max(0, end - hours + 1); i <= end; i++) {
    const h = hourly[i];
    if (h.posthog === null) return null;
    if (h.supabase === null) continue;
    missing += h.posthog - h.supabase;
  }
  return missing;
}

function evaluateScale(hourly: WindowSample[], hours: number, minVolume: number, cfg: MonitorConfig, warnTier = false): ScaleResult | null {
  if (hourly.length < hours) return null;
  const verdicts = rollup(hourly, hours, cfg).map((w, k) =>
    // Warning tier needs loss that is still happening: events missing in the window's last shortHours.
    evaluateWindow(w, cfg, minVolume, warnTier && (missingAt(hourly, k + hours - 1, cfg.shortHours) ?? 0) >= 1),
  );
  const lossCount = warnTier ? trailingLossRun(verdicts) : 0;
  const bad = trailingBadRun(verdicts);
  const weakOnly = bad.evidence.length > 0 && bad.evidence.every((e) => e === "baseline_drop");
  const needed = weakOnly ? cfg.baselineConsecutiveWindows : cfg.consecutiveWindows;
  let nonBadRun = 0;
  for (let i = verdicts.length - 1; i >= 0 && verdicts[i].status !== "bad" && verdicts[i].status !== "warn"; i--) nonBadRun++;
  return {
    verdicts,
    triggered: bad.count >= needed,
    warned: warnTier && lossCount >= cfg.warnConsecutiveWindows,
    lossCount,
    badCount: bad.count,
    evidence: bad.evidence,
    okRun: trailingOkRun(verdicts),
    nonBadRun,
  };
}

export function decide(input: {
  serverId: string;
  /** HOURLY samples, oldest -> newest, all ending >= lagMinutes before nowMs. See requiredHours(). */
  windows: WindowSample[];
  state: StateInput;
  nowMs: number;
  config?: MonitorConfig;
}): Decision {
  const cfg = input.config ?? DEFAULT_CONFIG;
  const { serverId, nowMs, state, windows } = input;
  const short = evaluateScale(windows, cfg.shortHours, cfg.minVolume, cfg);
  const long = evaluateScale(windows, cfg.longHours, cfg.longMinVolume, cfg, true);
  const verdicts = (short ?? long)?.verdicts ?? [];
  const fired = [short, long].filter((r): r is ScaleResult => r !== null && r.triggered);
  const severe = fired.length > 0;
  const warned = !severe && long !== null && long.warned;
  const triggered = severe || warned;
  const severity: Severity = severe ? "severe" : "warning";
  const evidence = severe ? [...new Set(fired.flatMap((r) => r.evidence))] : warned ? (["partial_loss"] as EvidenceKind[]) : [];
  const badWindows = severe ? Math.max(0, ...fired.map((r) => r.badCount)) : warned ? long!.lossCount : 0;

  if (state !== "unavailable" && state.open) {
    const key = state.incidentKey ?? `${serverId}:unknown`;
    const openSeverity: Severity = state.severity === "warning" ? "warning" : "severe";
    if (severe && openSeverity === "warning") {
      // Escalation: a warning incident got worse. Alert now, regardless of the reminder interval.
      return { action: "alert", reason: "incident_escalated", incidentKey: key, alertKey: `mcp-persist-alert-${key}-severe`, severity, evidence, badWindows, verdicts };
    }
    if (triggered) {
      const renotifyMs = cfg.renotifyHours * 3_600_000;
      const since = state.lastAlertAtMs ?? state.openedAtMs;
      if (since !== null && nowMs - since >= renotifyMs) {
        const n = Math.floor((nowMs - (state.openedAtMs ?? since)) / renotifyMs);
        // A severe incident that eased to partial loss keeps its severe label (no silent downgrade).
        const remindSeverity: Severity = openSeverity === "severe" ? "severe" : severity;
        return { action: "alert", reason: "incident_renotify", incidentKey: key, alertKey: `mcp-persist-alert-${key}-r${n}`, severity: remindSeverity, evidence, badWindows, verdicts };
      }
      return { action: "none", reason: "incident_already_open", verdicts };
    }
    if (short && short.okRun >= cfg.recoveryWindows) {
      return { action: "recover", reason: "persistence_restored", incidentKey: key, alertKey: `mcp-persist-recover-${key}`, verdicts };
    }
    if (short && short.nonBadRun >= cfg.staleCloseWindows) {
      // Open for a full day of non-bad windows, but never enough real traffic to confirm recovery.
      return { action: "recover", reason: "no_evidence_stale", incidentKey: key, alertKey: `mcp-persist-recover-${key}`, verdicts };
    }
    return { action: "none", reason: "incident_open_awaiting_recovery", verdicts };
  }

  if (!triggered) {
    const anyBad = [short, long].some((r) => r && (r.badCount > 0 || r.lossCount > 0));
    return { action: "none", reason: anyBad ? "bad_windows_below_threshold" : "healthy_or_inactive", verdicts };
  }

  const latest = windows[windows.length - 1];
  const incidentKey =
    state === "unavailable"
      ? `${serverId}:fb${fallbackBucket(nowMs, cfg)}`
      : `${serverId}:${latest.startMs}`;
  return {
    action: "alert",
    reason: state === "unavailable" ? "state_unavailable_fallback_dedup" : "new_incident",
    incidentKey,
    // Severity is part of the key so a later escalation is never deduped against the warning.
    alertKey: `mcp-persist-alert-${incidentKey}${severity === "warning" ? "-warn" : ""}`,
    severity,
    evidence,
    badWindows,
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
    longMinVolume: num("MCP_PERSIST_LONG_MIN_VOLUME", d.longMinVolume),
    shortHours: Math.max(1, Math.floor(num("MCP_PERSIST_SHORT_HOURS", d.shortHours))),
    longHours: Math.max(1, Math.floor(num("MCP_PERSIST_LONG_HOURS", d.longHours))),
    divergencePct: Math.min(100, num("MCP_PERSIST_DIVERGENCE_PCT", d.divergencePct)),
    warnDivergencePct: Math.min(100, num("MCP_PERSIST_WARN_DIVERGENCE_PCT", d.warnDivergencePct)),
    warnMinMissing: Math.max(1, num("MCP_PERSIST_WARN_MIN_MISSING", d.warnMinMissing)),
    warnConsecutiveWindows: Math.max(1, Math.floor(num("MCP_PERSIST_WARN_CONSECUTIVE_WINDOWS", d.warnConsecutiveWindows))),
    consecutiveWindows: Math.max(1, num("MCP_PERSIST_CONSECUTIVE_WINDOWS", d.consecutiveWindows)),
    baselineConsecutiveWindows: Math.max(1, num("MCP_PERSIST_BASELINE_CONSECUTIVE_WINDOWS", d.baselineConsecutiveWindows)),
    minInsertFailures: Math.max(1, num("MCP_PERSIST_MIN_INSERT_FAILURES", d.minInsertFailures)),
    failureRatePct: num("MCP_PERSIST_FAILURE_RATE_PCT", d.failureRatePct),
    recoveryWindows: Math.max(1, num("MCP_PERSIST_RECOVERY_WINDOWS", d.recoveryWindows)),
    staleCloseWindows: Math.max(1, Math.floor(num("MCP_PERSIST_STALE_CLOSE_WINDOWS", d.staleCloseWindows))),
    renotifyHours: Math.max(1, num("MCP_PERSIST_RENOTIFY_HOURS", d.renotifyHours)),
    unreachableHours: Math.max(1, Math.floor(num("MCP_PERSIST_UNREACHABLE_HOURS", d.unreachableHours))),
    fallbackDedupHours: Math.max(1, num("MCP_PERSIST_FALLBACK_DEDUP_HOURS", d.fallbackDedupHours)),
    lagMinutes: num("MCP_PERSIST_LAG_MINUTES", d.lagMinutes),
    windowMinutes: d.windowMinutes,
  };
}
