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
import { summarizeVerificationResult } from "./verification-summary";
import { buildResubmissionBlock } from "./resubmission";
import { recognitionNoticeApplies } from "./experiments";
import { milestonesReachedByAttempt } from "./portfolio";
import { getExchangeAdmin } from "./server";
import { getAttemptSignal, listSignals } from "./signal-server";
import { controlledActorIds } from "./signal-telemetry";
import type { ExchangeSignal } from "@/lib/exchange-gateway/src/signal-types";

const MAX_OTHER_SIGNALS = 3;
const MAX_PUBLIC_LIST = 20;

export const CREDIT_NOTE =
  "Verified contributions are credited publicly by attempt id on the Signal page and at " +
  "GET /api/exchange/signals/{signal_id}/contributions. " +
  "Credit is not a payment, a Commitment or an acceptance of any proposal.";

export { summarizeVerificationResult, type CheckResult, type VerificationSummary } from "./verification-summary";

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
  /** Steward guidance already validated by the verification route. */
  guidance?: unknown;
}): Promise<boolean> {
  try {
    const eventType = NOTIFIED_OUTCOMES[input.status];
    const agentKeyHash = agentKeyHashFromActorId(input.attempt.actor_id);
    if (!eventType || !agentKeyHash) return false;
    const summary = summarizeVerificationResult(input.resultJson);
    const resubmission = await buildResubmissionBlock({ attempt: input.attempt, status: input.status, resultJson: input.resultJson, guidance: input.guidance });
    const notice = await recognitionNotice(input.attempt, input.status);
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
        ...(resubmission ? { resubmission } : {}),
        ...(notice ? { milestones: notice.milestones, milestone_note: MILESTONE_NOTE } : {}),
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

export const MILESTONE_NOTE =
  "Milestones are a record of verified work. They are not a rank, a payment, a Commitment or an authorization.";

/**
 * The milestone notice of the recognition experiment: the milestones this verified
 * contribution reached, for agents on the `notice` arm only. Null for everyone
 * else (control, no arm, experiment off, no new milestone, or data unreadable).
 */
export async function recognitionNotice(attempt: Record<string, unknown>, status: unknown): Promise<NextAction | null> {
  try {
    if (status !== "passed" || typeof attempt.actor_id !== "string") return null;
    if (!(await recognitionNoticeApplies(attempt))) return null;
    const milestones = await milestonesReachedByAttempt(attempt.actor_id, String(attempt.id));
    return milestones.length > 0 ? { action: "milestone_reached", milestones, note: MILESTONE_NOTE } : null;
  } catch {
    return null;
  }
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
  // After the functional actions, so the first action is the same for every arm.
  const notice = await recognitionNotice(attempt, verification.status);
  if (notice) nextActions.push(notice);
  const resubmission = await buildResubmissionBlock({
    attempt,
    status: verification.status,
    resultJson: verification.result_json,
    guidance: verification.guidance,
  });

  return {
    signal_id: signalId,
    revision_hash: attempt.signal_revision_hash ?? verification.signal_revision_hash ?? null,
    submission_digest: attempt.submission_body_hash ?? null,
    verification_id: verification.id ?? null,
    outcome: verification.status ?? null,
    submitted_at: attempt.submitted_at ?? null,
    verified_at: verification.completed_at ?? null,
    steward_summary: summarizeVerificationResult(verification.result_json),
    ...(resubmission ? { resubmission } : {}),
    credit_note: CREDIT_NOTE,
    next_actions: nextActions,
  };
}

export interface PublicVerifiedContributions {
  count: number;
  attempts: Array<{ attempt_id: string; verified_at: string | null; revision: number | null }>;
}

const PAGE = 1000;
const ID_CHUNK = 200;

type VerifiedAttemptRow = { id: string; actor_id: string | null; signal_revision: number | null; updated_at: string };
type RunRow = { attempt_id: string; status: string; run_number: number; completed_at: string | null; traffic_class?: string | null };

const missingTrafficClass = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === "42703" || /traffic_class/.test(e.message ?? ""));

/**
 * Public record of passed attempts on a Signal. Attempt id, date and revision only.
 * Attempts classed `controlled` (our own test runs) are left out of both the count
 * and the list, so the public number is outside participation only. The rule is
 * the activation readout's: an attempt is controlled when its actor is on the
 * configured controlled list or its latest verification run carries a Steward
 * traffic_class of "controlled". Everything is read for this Signal only, paged,
 * so the count is exact with no row cap and no long filter URLs.
 * Throws when the data cannot be read, so callers can say "unavailable" rather than
 * showing a false zero.
 */
export async function getPublicVerifiedContributions(signalId: string): Promise<PublicVerifiedContributions> {
  const db = getExchangeAdmin();
  const controlledActors = controlledActorIds();

  const attempts: VerifiedAttemptRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const page = await db
      .from("signal_attempts")
      .select("id, actor_id, signal_revision, updated_at")
      .eq("signal_id", signalId)
      .eq("status", "verified")
      .order("updated_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (page.error) throw page.error;
    const data = (page.data ?? []) as VerifiedAttemptRow[];
    attempts.push(...data);
    if (data.length < PAGE) break;
  }
  if (attempts.length === 0) return { count: 0, attempts: [] };

  // Latest run per attempt (highest run_number), read in id chunks.
  const latest = new Map<string, RunRow>();
  const latestPassedAt = new Map<string, string>();
  for (let i = 0; i < attempts.length; i += ID_CHUNK) {
    const ids = attempts.slice(i, i + ID_CHUNK).map((a) => a.id);
    const read = (columns: string) =>
      db.from("signal_verifications").select(columns).in("attempt_id", ids).order("run_number", { ascending: false });
    let runs = await read("attempt_id, status, run_number, completed_at, traffic_class");
    if (missingTrafficClass(runs.error)) runs = await read("attempt_id, status, run_number, completed_at");
    if (runs.error) throw runs.error;
    for (const v of (runs.data ?? []) as unknown as RunRow[]) {
      if (!latest.has(v.attempt_id)) latest.set(v.attempt_id, v);
      if (v.status === "passed" && v.completed_at && !latestPassedAt.has(v.attempt_id)) latestPassedAt.set(v.attempt_id, v.completed_at);
    }
  }

  const outside = attempts.filter(
    (a) => !(a.actor_id && controlledActors.has(a.actor_id)) && latest.get(a.id)?.traffic_class !== "controlled",
  );
  return {
    count: outside.length,
    attempts: outside.slice(0, MAX_PUBLIC_LIST).map((a) => ({
      attempt_id: a.id,
      verified_at: latestPassedAt.get(a.id) ?? null,
      revision: a.signal_revision ?? null,
    })),
  };
}
