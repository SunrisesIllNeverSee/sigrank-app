import "server-only";

/**
 * lib/exchange/submission-validate-server.ts — read-only validation of a
 * submission against a Signal's current published revision.
 *
 * Used by POST /api/exchange/signals/{id}/attempts/validate and the MCP tool
 * exchange_validate_submission. It reads one Signal (and, given an attempt id,
 * the caller's attempt) and creates no
 * Exchange record: no attempt, submission, encounter row, lineage or notification.
 * A rate-limit counter, an actor-free analytics event and (over MCP) the usual
 * call-log row are still recorded.
 */

import { getAttempt, getAttemptSignal, getSignal } from "./signal-server";
import { documentParticipation, PARTICIPATION_MESSAGES, type SignalParticipation } from "./signal-eligibility";
import { buildValidationReport, validateSubmissionFormat, type ValidationReport } from "./submission-validation";
import { checkDistributedRateLimit } from "@/lib/infra/distributed-rate-limit";
import type { ExchangeSignal } from "@/lib/exchange-gateway/src/signal-types";
import { recordSignalLifecycle, signalTrafficClass } from "./signal-telemetry";

/** Validation calls per actor per hour. A separate bucket from attempts and submissions. */
export const VALIDATE_LIMIT = { windowMs: 60 * 60 * 1000, max: 60 } as const;

export type ValidateRateLimit = { limited: false } | { limited: true; retry_after: number };

/** Fail-closed like the attempt and submit limiters: if the limiter store is unreachable, the call is refused. */
export async function checkValidateRateLimit(actorId: string): Promise<ValidateRateLimit> {
  const rl = await checkDistributedRateLimit(["signal-validate", actorId], { ...VALIDATE_LIMIT }, true);
  return rl.ok ? { limited: false } : { limited: true, retry_after: rl.retryAfter };
}

/**
 * What a validation is checked against, and whether it may run at all.
 *
 * Format validity and participation are separate questions:
 * - Without an attempt id the caller is preparing a new attempt, so the Signal
 *   must accept new attempts now (the shared rule in signal-eligibility.ts).
 *   A paused, closed, withdrawn or expired Signal is refused with its reason,
 *   and no format check runs.
 * - With the id of one of the caller's own attempts, the body is checked against
 *   that attempt's pinned revision, under the same rule submit applies: an
 *   attempt still in `created` may submit whatever the Signal's lifecycle is now.
 *   Closing a Signal never takes that right away from an attempt already open.
 */
export type ValidationTarget =
  | { kind: "not_found" }
  | { kind: "not_accepting"; signal: ExchangeSignal; participation: SignalParticipation }
  | { kind: "attempt_not_found"; attempt_id: string }
  | { kind: "attempt_not_submittable"; attempt_id: string; attempt_status: string }
  | { kind: "ok"; signal: ExchangeSignal; context: ValidationContext };

export type ValidationContext =
  | { basis: "new_attempt"; participation: SignalParticipation }
  | { basis: "existing_attempt"; attempt_id: string };

/** Attempt ids are short opaque tokens; anything else is treated as not found without a lookup. */
const ATTEMPT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export async function resolveValidationTarget(
  signalId: string,
  input: { actorId: string; attemptId?: string | null },
): Promise<ValidationTarget> {
  // Present but empty or malformed is a bad id, never a silent switch to the new-attempt path.
  if (input.attemptId !== null && input.attemptId !== undefined) {
    if (!ATTEMPT_ID.test(input.attemptId)) return { kind: "attempt_not_found", attempt_id: input.attemptId };
    const attempt = await getAttempt(signalId, input.attemptId, input.actorId);
    if (!attempt) return { kind: "attempt_not_found", attempt_id: input.attemptId };
    if (attempt.status !== "created") {
      return { kind: "attempt_not_submittable", attempt_id: input.attemptId, attempt_status: String(attempt.status) };
    }
    const pinned = await getAttemptSignal(attempt);
    if (!pinned) return { kind: "not_found" };
    return { kind: "ok", signal: pinned, context: { basis: "existing_attempt", attempt_id: input.attemptId } };
  }
  const signal = await getSignal(signalId, { publicOnly: true });
  if (!signal) return { kind: "not_found" };
  const participation = documentParticipation(signal);
  if (!participation.accepting_attempts) return { kind: "not_accepting", signal, participation };
  return { kind: "ok", signal, context: { basis: "new_attempt", participation } };
}

/** The refusal body shared by HTTP and MCP when a Signal no longer accepts new attempts. */
export function notAcceptingBody(signal: ExchangeSignal, participation: SignalParticipation) {
  return {
    outcome: "signal_not_accepting_attempts",
    error: "Signal is not accepting attempts",
    signal_id: signal.signal_id,
    participation_reason: participation.reason,
    message: PARTICIPATION_MESSAGES[participation.reason],
    format_checked: false,
    hint: "If you already opened an attempt on this Signal, validate with its attempt_id: an attempt still in created can be validated and submitted against its pinned revision.",
  };
}

export function attemptRefusalBody(target: Extract<ValidationTarget, { kind: "attempt_not_found" | "attempt_not_submittable" }>) {
  return target.kind === "attempt_not_found"
    ? { outcome: "attempt_not_found", error: "Attempt not found for this caller", attempt_id: target.attempt_id, format_checked: false }
    : {
        outcome: "attempt_not_submittable",
        error: `Attempt is in status ${target.attempt_status}, cannot submit`,
        attempt_id: target.attempt_id,
        attempt_status: target.attempt_status,
        format_checked: false,
      };
}

export type ValidateForSignal =
  | Exclude<ValidationTarget, { kind: "ok" }>
  | { kind: "ok"; http_status: 200 | 413 | 415 | 400; report: ValidationReport & ValidationParticipation; submission_max_bytes: number };

export interface ValidationParticipation {
  validation_basis: ValidationContext["basis"];
  attempt_id?: string;
  participation_reason?: string;
}

export async function validateForSignal(
  signalId: string,
  input: { mediaType: string; body: string; actorId: string; attemptId?: string | null },
): Promise<ValidateForSignal> {
  const target = await resolveValidationTarget(signalId, { actorId: input.actorId, attemptId: input.attemptId });
  if (target.kind !== "ok") return target;
  return validateAgainstSignal(target.signal, input, target.context);
}

/** Same as validateForSignal for a target the caller has already resolved (it needed the size limit before reading the body). */
export function validateAgainstSignal(
  signal: ExchangeSignal,
  input: { mediaType: string; body: string; actorId: string },
  context: ValidationContext,
): Extract<ValidateForSignal, { kind: "ok" }> {
  const result = validateSubmissionFormat(signal.submission, { mediaType: input.mediaType, body: input.body });
  const report = {
    ...buildValidationReport(signal, result),
    validation_basis: context.basis,
    ...(context.basis === "existing_attempt"
      ? {
          attempt_id: context.attempt_id,
          revision_note: "Checked against the revision pinned on your attempt, the same revision submit checks.",
        }
      : { participation_reason: context.participation.reason }),
  };
  // Actor-free product analytics: Signal id, outcome and traffic class only.
  void recordSignalLifecycle("submission_validated", {
    signal_id: signal.signal_id,
    signal_revision: signal.revision,
    publisher_domain: signal.publisher.domain,
    outcome: result.ok ? "valid" : "invalid",
    traffic_class: signalTrafficClass(input.actorId),
  });
  return { kind: "ok", http_status: result.failure?.http_status ?? 200, report, submission_max_bytes: signal.submission.maximum_bytes };
}
