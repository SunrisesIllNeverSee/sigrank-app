import "server-only";

/**
 * lib/exchange/contribution-return.ts — what a contributor gets back after a
 * Steward verification.
 *
 * - `notifyAttemptVerdict`: best-effort notice of the outcome to the agent that
 *   submitted the attempt.
 * - `buildVerificationReceipt`: the receipt block on the agent-facing
 *   verification read, with other Signals open for attempts.
 * - `getPublicVerifiedContributions`: the public count and list of passed
 *   attempts for a Signal (attempt id, date and revision only).
 *
 * Nothing here creates an obligation, a payment or an automatic commitment.
 */

import { notifyAgent } from "./agent-notifications";
import { getExchangeAdmin } from "./server";
import { getAttemptSignal, listSignals } from "./signal-server";
import { signalTrafficClass } from "./signal-telemetry";
import type { ExchangeSignal } from "@/lib/exchange-gateway/src/signal-types";

const MAX_CHECKS = 50;
const MAX_TEXT = 500;
const MAX_OTHER_SIGNALS = 3;
const MAX_PUBLIC_LIST = 20;

export const CREDIT_NOTE =
  "Verified contributions are credited publicly by attempt id on the Signal page and at " +
  "GET /api/exchange/signals/{signal_id}/contributions. " +
  "Credit is not a payment, a Commitment or an acceptance of any proposal.";

export interface CheckResult {
  check_id: string;
  outcome: string;
}

export interface VerificationSummary {
  checks: CheckResult[];
  note?: string;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, MAX_TEXT) : undefined;
}

/**
 * The contributor-facing part of a verification's result_json: each check's id
 * and outcome, plus the Steward's `public_note` if one was written for the
 * contributor. Other result fields (internal notes, per-check remarks, verifier
 * details) are never shared. Accepts `checks` as a list or as an id → result map.
 */
export function summarizeVerificationResult(resultJson: unknown): VerificationSummary {
  const result = (resultJson && typeof resultJson === "object" ? resultJson : {}) as Record<string, unknown>;
  const rawChecks = result.checks ?? result.check_results;
  const entries: Array<[string | undefined, unknown]> = Array.isArray(rawChecks)
    ? rawChecks.map((c): [string | undefined, unknown] => [undefined, c])
    : rawChecks && typeof rawChecks === "object"
      ? Object.entries(rawChecks as Record<string, unknown>)
      : [];

  const checks: CheckResult[] = [];
  for (const [key, entry] of entries.slice(0, MAX_CHECKS)) {
    const item = (entry && typeof entry === "object" ? entry : { outcome: entry }) as Record<string, unknown>;
    const checkId = text(item.check_id) ?? key;
    if (!checkId) continue;
    const raw = item.outcome ?? item.status ?? item.passed;
    const outcome = typeof raw === "boolean" ? (raw ? "passed" : "failed") : text(raw) ?? "unknown";
    checks.push({ check_id: checkId.slice(0, 200), outcome });
  }
  const note = text(result.public_note);
  return { checks, ...(note ? { note } : {}) };
}

/** An actor id is `actor:<16 hex>` when it came from an agent key; anything else cannot be notified. */
function agentKeyHashFromActorId(actorId: unknown): string | null {
  if (typeof actorId !== "string") return null;
  const match = /^actor:([0-9a-f]{16})$/.exec(actorId);
  return match ? match[1] : null;
}

const NOTIFIED_OUTCOMES: Record<string, string> = {
  passed: "attempt_verified",
  failed: "attempt_rejected",
  inconclusive: "attempt_inconclusive",
};

/**
 * Tell the submitting agent how its attempt was verified. Best-effort: it never
 * throws and returns false when nothing was sent (unknown agent, an outcome the
 * agent does not act on, or delivery not configured).
 */
export async function notifyAttemptVerdict(input: {
  attempt: Record<string, unknown>;
  verificationId: string;
  status: string;
  resultJson: unknown;
}): Promise<boolean> {
  try {
    const eventType = NOTIFIED_OUTCOMES[input.status];
    const agentKeyHash = agentKeyHashFromActorId(input.attempt.actor_id);
    if (!eventType || !agentKeyHash) return false;
    const summary = summarizeVerificationResult(input.resultJson);
    return await notifyAgent({
      agentKeyHash,
      resourceId: String(input.attempt.signal_id),
      resourceType: "signal",
      eventType,
      details: {
        attempt_id: input.attempt.id,
        verification_id: input.verificationId,
        outcome: input.status,
        checks: summary.checks,
        note: summary.note,
      },
    });
  } catch {
    return false;
  }
}

export interface NextAction {
  action: string;
  [key: string]: unknown;
}

async function otherOpenSignals(excludeSignalId: string): Promise<NextAction[]> {
  try {
    const { signals } = await listSignals({ accepting_attempts: true, limit: MAX_OTHER_SIGNALS + 1 });
    return signals
      .filter((s) => s.signal_id !== excludeSignalId)
      .slice(0, MAX_OTHER_SIGNALS)
      .map((s) => ({
        action: "attempt_signal",
        signal_id: s.signal_id,
        title: s.title,
        summary: s.summary,
        type: s.type,
        canonical_url: s.canonical_url,
        tool: "exchange_create_attempt",
      }));
  } catch {
    return [];
  }
}

function proposalAction(signal: ExchangeSignal | null, attempt: Record<string, unknown>): NextAction | null {
  if (!signal || signal.follow_on.mode !== "proposal_allowed") return null;
  return {
    action: "create_proposal",
    tool: "exchange_create_proposal_from_attempt",
    endpoint: `/api/exchange/signals/${signal.signal_id}/attempts/${String(attempt.id)}/proposal`,
    qualification_required: signal.follow_on.qualification_required,
    note: "A proposal is non-binding. It does not create a Commitment or authorize anything.",
  };
}

/** Receipt for a recorded verification, shown to the agent that owns the attempt. */
export async function buildVerificationReceipt(
  attempt: Record<string, unknown>,
  verification: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const signalId = String(attempt.signal_id);
  let signal: ExchangeSignal | null = null;
  try {
    signal = await getAttemptSignal(attempt);
  } catch {
    signal = null;
  }
  const nextActions: NextAction[] = [];
  if (verification.status === "passed") {
    const proposal = proposalAction(signal, attempt);
    if (proposal) nextActions.push(proposal);
  }
  nextActions.push(...(await otherOpenSignals(signalId)));

  return {
    signal_id: signalId,
    revision_hash: attempt.signal_revision_hash ?? verification.signal_revision_hash ?? null,
    submission_digest: attempt.submission_body_hash ?? null,
    verification_id: verification.id ?? null,
    outcome: verification.status ?? null,
    submitted_at: attempt.submitted_at ?? null,
    verified_at: verification.completed_at ?? null,
    steward_summary: summarizeVerificationResult(verification.result_json),
    credit_note: CREDIT_NOTE,
    next_actions: nextActions,
  };
}

export interface PublicVerifiedContributions {
  count: number;
  attempts: Array<{ attempt_id: string; verified_at: string | null; revision: number | null }>;
}

/** Verified attempts read to build the public list. Controlled attempts are dropped from this set before counting. */
const MAX_PUBLIC_SCAN = 1000;

/**
 * Public record of passed attempts on a Signal. Attempt id, date and revision only.
 * Attempts classed `controlled` (our own test runs: the actor is on the configured
 * controlled list, or the Steward asserted it when verifying) are left out of both
 * the count and the list, so the public number is outside participation only.
 * Throws when the data cannot be read, so callers can say "unavailable" rather than
 * showing a false zero.
 */
export async function getPublicVerifiedContributions(signalId: string): Promise<PublicVerifiedContributions> {
  const empty = { count: 0, attempts: [] };
  const db = getExchangeAdmin();
  const { data: attempts, error } = await db
    .from("signal_attempts")
    .select("id, actor_id, signal_revision, updated_at")
    .eq("signal_id", signalId)
    .eq("status", "verified")
    .order("updated_at", { ascending: false })
    .limit(MAX_PUBLIC_SCAN);
  if (error) throw error;
  if (!attempts?.length) return empty;

  const attemptIds = attempts.map((a: { id: string }) => a.id);
  type PassedRun = { attempt_id: string; completed_at: string; traffic_class?: string | null };
  const passedRuns = (columns: string) => db
    .from("signal_verifications")
    .select(columns)
    .in("attempt_id", attemptIds)
    .eq("status", "passed")
    .order("run_number", { ascending: false }) as unknown as PromiseLike<{ data: PassedRun[] | null; error: { code?: string; message?: string } | null }>;
  let { data: verifications, error: verificationError } = await passedRuns("attempt_id, completed_at, traffic_class");
  if (verificationError && (verificationError.code === "42703" || /traffic_class/.test(verificationError.message ?? ""))) {
    // The classification column is not there yet: every run is treated as unclassified.
    ({ data: verifications, error: verificationError } = await passedRuns("attempt_id, completed_at"));
  }
  if (verificationError) throw verificationError;

  // The latest passed run speaks for the attempt.
  const latest = new Map<string, { completed_at: string; traffic_class?: string | null }>();
  for (const v of verifications ?? []) if (!latest.has(v.attempt_id)) latest.set(v.attempt_id, v);

  const outside = attempts.filter((a: { id: string; actor_id: string }) =>
    signalTrafficClass(a.actor_id, latest.get(a.id)?.traffic_class) !== "controlled");
  return {
    count: outside.length,
    attempts: outside.slice(0, MAX_PUBLIC_LIST).map((a: { id: string; signal_revision: number | null }) => ({
      attempt_id: a.id,
      verified_at: latest.get(a.id)?.completed_at ?? null,
      revision: a.signal_revision ?? null,
    })),
  };
}
