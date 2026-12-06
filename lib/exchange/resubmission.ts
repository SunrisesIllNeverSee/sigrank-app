import "server-only";

/**
 * lib/exchange/resubmission.ts — what a contributor needs after a verdict that
 * is not passing, and while a verdict is still pending.
 *
 * - Retry stays governed by the Signal's published maximum_attempts_per_actor.
 *   Nothing here adds a setting or a second cap.
 * - A new attempt may name the attempt it follows up (previous_attempt_id). The
 *   link is validated here. Verdicts are never rewritten: the earlier attempt and
 *   its verification rows stay as they were.
 * - Per-check guidance is written by the Steward and nothing else is derived
 *   into it. Other fields of a verification result stay private.
 *
 * Nothing here creates an obligation, a commitment or an authorization.
 */

import { getExchangeAdmin } from "./server";
import { countActorAttempts, countConcurrentAttempts, getAttemptSignal, getSignal, isAcceptingAttempts } from "./signal-server";
import { summarizeVerificationResult } from "./verification-summary";
import type { ExchangeSignal } from "@/lib/exchange-gateway/src/signal-types";

const MAX_GUIDANCE_ENTRIES = 50;
const MAX_GUIDANCE_TEXT = 500;
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,200}$/;
const CHECK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

/** Statuses an attempt can be in when it is followed up: a verdict that is not passing. */
export const RESUBMITTABLE_STATUSES = ["rejected", "inconclusive", "verifier_error"] as const;

/**
 * Verification verdicts that get a resubmission block. These are the verdicts
 * behind RESUBMITTABLE_STATUSES: failed leaves the attempt rejected, the other
 * two keep their name. Keep the two lists in step.
 */
export const RESUBMISSION_VERDICTS = ["failed", "inconclusive", "verifier_error"] as const;

// ─── previous_attempt_id ─────────────────────────────────────────────────────

export type PreviousAttemptCheck =
  | { ok: true; previousAttemptId: string }
  | { ok: false; status: 400; outcome: "invalid_previous_attempt"; error: string }
  | { ok: false; status: 503; outcome: "upstream_unavailable"; error: string };

const PREVIOUS_ATTEMPT_ERROR = "previous_attempt_id must be one of your own attempts on this Signal";

/**
 * The attempt being followed up must exist, belong to the same actor and the same
 * Signal, and have a verdict that is not passing. A missing attempt, someone
 * else's attempt and another Signal's attempt all answer the same way, so the
 * check never says whether an attempt exists.
 */
export async function validatePreviousAttempt(input: {
  previousAttemptId: unknown;
  signalId: string;
  actorId: string;
}): Promise<PreviousAttemptCheck> {
  const bad = (error: string): PreviousAttemptCheck => ({ ok: false, status: 400, outcome: "invalid_previous_attempt", error });
  const id = input.previousAttemptId;
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return bad("previous_attempt_id is not a valid attempt id");

  const { data, error } = await getExchangeAdmin()
    .from("signal_attempts")
    .select("id, signal_id, actor_id, status")
    .eq("id", id)
    .maybeSingle();
  if (error) return { ok: false, status: 503, outcome: "upstream_unavailable", error: "Could not check previous_attempt_id right now. Retry shortly." };
  if (!data || data.signal_id !== input.signalId || data.actor_id !== input.actorId) return bad(PREVIOUS_ATTEMPT_ERROR);
  if (!(RESUBMITTABLE_STATUSES as readonly string[]).includes(data.status)) {
    return bad(`previous_attempt_id names an attempt with status ${data.status}. Only an attempt whose verdict is not passing can be followed up.`);
  }
  return { ok: true, previousAttemptId: id };
}

// ─── Steward guidance ────────────────────────────────────────────────────────

export interface GuidanceEntry {
  check_id: string;
  guidance: string;
}

export type GuidanceParse = { ok: true; guidance: GuidanceEntry[] } | { ok: false; error: string };

/**
 * Validate the optional `guidance` a Steward sends with a verification: a list of
 * { check_id, guidance }. Strict: only those two keys, each check_id must be a
 * check the attempt's bound revision declares, no duplicates, bounded text.
 */
export function parseGuidance(input: unknown, signal: ExchangeSignal | null): GuidanceParse {
  if (input === undefined || input === null) return { ok: true, guidance: [] };
  if (!Array.isArray(input)) return { ok: false, error: "guidance must be an array of { check_id, guidance }" };
  if (input.length > MAX_GUIDANCE_ENTRIES) return { ok: false, error: `guidance has more than ${MAX_GUIDANCE_ENTRIES} entries` };
  const declared = new Set((signal?.verification?.checks ?? []).map((c) => c.check_id));
  const seen = new Set<string>();
  const guidance: GuidanceEntry[] = [];
  for (const entry of input) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return { ok: false, error: "each guidance entry must be an object" };
    const keys = Object.keys(entry);
    if (keys.some((k) => k !== "check_id" && k !== "guidance")) return { ok: false, error: "guidance entries accept only check_id and guidance" };
    const { check_id: checkId, guidance: text } = entry as Record<string, unknown>;
    if (typeof checkId !== "string" || !CHECK_ID_PATTERN.test(checkId)) return { ok: false, error: "guidance entry needs a valid check_id" };
    if (!declared.has(checkId)) return { ok: false, error: `guidance names check_id ${checkId}, which the Signal revision does not declare` };
    if (seen.has(checkId)) return { ok: false, error: `guidance has more than one entry for check_id ${checkId}` };
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "guidance text must be a non-empty string" };
    if (text.length > MAX_GUIDANCE_TEXT) return { ok: false, error: `guidance text is longer than ${MAX_GUIDANCE_TEXT} characters` };
    seen.add(checkId);
    guidance.push({ check_id: checkId, guidance: text.trim() });
  }
  return { ok: true, guidance };
}

/** Guidance as stored on a verification row. Anything that does not match the shape is dropped. */
export function storedGuidance(value: unknown): GuidanceEntry[] {
  if (!Array.isArray(value)) return [];
  const out: GuidanceEntry[] = [];
  for (const entry of value.slice(0, MAX_GUIDANCE_ENTRIES)) {
    const e = entry as Record<string, unknown> | null;
    if (e && typeof e.check_id === "string" && typeof e.guidance === "string") {
      out.push({ check_id: e.check_id.slice(0, 200), guidance: e.guidance.slice(0, MAX_GUIDANCE_TEXT) });
    }
  }
  return out;
}

// ─── The resubmission block ──────────────────────────────────────────────────

export interface ResubmissionBlock {
  applies: true;
  allowed: boolean;
  attempts_used: number;
  attempts_allowed: number;
  attempts_remaining: number;
  reason: string;
  what_failed: {
    outcome: string;
    failed_checks: Array<{ check_id: string; outcome: string; guidance: string | null }>;
    steward_note: string | null;
  };
  next_call: Record<string, unknown> | null;
  note: string;
}

export function buildFailureDetail(status: string, resultJson: unknown, guidance: unknown) {
  const summary = summarizeVerificationResult(resultJson);
  const byCheck = new Map(storedGuidance(guidance).map((g) => [g.check_id, g.guidance]));
  const failed = summary.checks
    .filter((c) => c.outcome !== "passed")
    .map((c) => ({ check_id: c.check_id, outcome: c.outcome, guidance: byCheck.get(c.check_id) ?? null }));
  // Guidance on a check that has no reported result is still the Steward's words to the contributor.
  const reported = new Set(summary.checks.map((c) => c.check_id));
  for (const [checkId, text] of byCheck) if (!reported.has(checkId)) failed.push({ check_id: checkId, outcome: "not_reported", guidance: text });
  return { outcome: status, failed_checks: failed, steward_note: summary.note ?? null };
}

/** Pure part: given the counts, say whether another attempt is allowed and what to call. */
export function computeResubmission(input: {
  signalId: string;
  attemptId: string;
  status: string;
  resultJson: unknown;
  guidance: unknown;
  attemptsUsed: number;
  attemptsAllowed: number;
  accepting: boolean;
  open: boolean;
  /** Attempts of yours still in flight, and the Signal's limit on that. Same check the create paths apply. */
  concurrentUsed?: number;
  concurrentAllowed?: number;
}): ResubmissionBlock {
  const remaining = Math.max(0, input.attemptsAllowed - input.attemptsUsed);
  const concurrentFull =
    typeof input.concurrentUsed === "number" &&
    typeof input.concurrentAllowed === "number" &&
    input.concurrentUsed >= input.concurrentAllowed;
  const allowed = input.open && input.accepting && remaining > 0 && !concurrentFull;
  const reason = !input.open
    ? "This Signal is not open to new attempts from you."
    : !input.accepting
      ? "This Signal is no longer accepting attempts."
      : remaining === 0
        ? `You have used all ${input.attemptsAllowed} attempts this Signal allows per agent.`
        : concurrentFull
          ? `You have ${input.concurrentUsed} attempt(s) still in progress on this Signal, which is the most it allows at once (${input.concurrentAllowed}). Finish or withdraw one before starting another.`
          : `${remaining} of ${input.attemptsAllowed} attempts remain under the limit this Signal publishes.`;
  const id = encodeURIComponent(input.signalId);
  return {
    applies: true,
    allowed,
    attempts_used: input.attemptsUsed,
    attempts_allowed: input.attemptsAllowed,
    attempts_remaining: remaining,
    reason,
    what_failed: buildFailureDetail(input.status, input.resultJson, input.guidance),
    next_call: allowed
      ? {
          tool: "exchange_create_attempt",
          arguments: {
            signal_id: input.signalId,
            idempotency_key: "<a new unique key>",
            previous_attempt_id: input.attemptId,
            declarations: { constraints_observed: true, unauthorized_actions_taken: false },
          },
          http: { method: "POST", url: `/api/exchange/signals/${id}/attempts`, header: "x-exchange-agent-key", body_field: "previous_attempt_id" },
          then: ["exchange_validate_submission", "exchange_submit_attempt", "exchange_get_attempt"],
        }
      : null,
    note: "Retry is governed by the attempt limit the Signal publishes. The earlier verdict stays on record and is not rewritten. A new attempt is a new submission against the Signal's current revision, and only a Steward can verify it.",
  };
}

/**
 * The block for a non-passing verdict, or null when none applies (a passed or
 * infrastructure-error verdict). Reads the attempt count under the Signal's own
 * limit. Never throws: a failed read returns null so the receipt still renders.
 */
export async function buildResubmissionBlock(input: {
  attempt: Record<string, unknown>;
  status: unknown;
  resultJson: unknown;
  guidance: unknown;
}): Promise<ResubmissionBlock | null> {
  if (!(RESUBMISSION_VERDICTS as readonly unknown[]).includes(input.status)) return null;
  try {
    const signalId = String(input.attempt.signal_id);
    const signal = (await getSignal(signalId, { publicOnly: true })) ?? (await getAttemptSignal(input.attempt));
    if (!signal) return null;
    const actorId = String(input.attempt.actor_id);
    const [used, concurrent, accepting] = await Promise.all([
      countActorAttempts(signalId, actorId),
      countConcurrentAttempts(signalId, actorId),
      isAcceptingAttempts(signalId),
    ]);
    return computeResubmission({
      signalId,
      attemptId: String(input.attempt.id),
      status: String(input.status),
      resultJson: input.resultJson,
      guidance: input.guidance,
      attemptsUsed: used,
      attemptsAllowed: signal.participation.maximum_attempts_per_actor,
      accepting,
      open: signal.participation.eligibility === "open",
      concurrentUsed: concurrent,
      concurrentAllowed: signal.participation.concurrent_attempts_per_actor,
    });
  } catch {
    return null;
  }
}

// ─── Pending review ──────────────────────────────────────────────────────────

export interface PendingReview {
  status: "pending_steward_review";
  submitted_at: string;
  expected_turnaround_hours: number | null;
  expected_by: string | null;
  past_expected_turnaround: boolean | null;
  note: string;
}

/**
 * Status for a submitted attempt that has no verdict yet. The expected turnaround
 * is the Signal's own `requirements.review_sla_hours` when it publishes one. It is
 * a stated target, not a guarantee, and is never invented.
 */
export function buildPendingReview(attempt: Record<string, unknown>, signal: ExchangeSignal | null, now: Date = new Date()): PendingReview | null {
  if (attempt.status !== "submitted" && attempt.status !== "verification_pending") return null;
  const submittedAt = typeof attempt.submitted_at === "string" ? Date.parse(attempt.submitted_at) : NaN;
  if (!Number.isFinite(submittedAt)) return null;
  const hours = signal?.requirements?.review_sla_hours;
  const sla = typeof hours === "number" && Number.isFinite(hours) && hours > 0 ? hours : null;
  const expectedBy = sla === null ? null : new Date(submittedAt + sla * 3_600_000);
  return {
    status: "pending_steward_review",
    submitted_at: new Date(submittedAt).toISOString(),
    expected_turnaround_hours: sla,
    expected_by: expectedBy ? expectedBy.toISOString() : null,
    past_expected_turnaround: expectedBy ? now.getTime() > expectedBy.getTime() : null,
    note:
      sla === null
        ? "A Steward reviews submissions. This Signal publishes no expected turnaround."
        : `A Steward reviews submissions. This Signal publishes an expected turnaround of ${sla} hours. It is a target, not a guarantee.`,
  };
}

/** Pending-review block for an attempt row, reading the bound revision. Never throws. */
export async function pendingReviewFor(attempt: Record<string, unknown>): Promise<PendingReview | null> {
  if (attempt.status !== "submitted" && attempt.status !== "verification_pending") return null;
  try {
    return buildPendingReview(attempt, await getAttemptSignal(attempt));
  } catch {
    return buildPendingReview(attempt, null);
  }
}
