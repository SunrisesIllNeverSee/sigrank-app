import "server-only";

/**
 * lib/exchange/submission-validate-server.ts — read-only validation of a
 * submission against a Signal's current published revision.
 *
 * Used by POST /api/exchange/signals/{id}/attempts/validate and the MCP tool
 * exchange_validate_submission. It reads one public Signal and creates no
 * Exchange record: no attempt, submission, encounter row, lineage or notification.
 * A rate-limit counter, an actor-free analytics event and (over MCP) the usual
 * call-log row are still recorded.
 */

import { getSignal } from "./signal-server";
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

export type ValidateForSignal =
  | { found: false }
  | { found: true; http_status: 200 | 413 | 415 | 400; report: ValidationReport; submission_max_bytes: number };

export async function validateForSignal(
  signalId: string,
  input: { mediaType: string; body: string; actorId: string },
): Promise<ValidateForSignal> {
  const signal = await getSignal(signalId, { publicOnly: true });
  if (!signal) return { found: false };
  return validateAgainstSignal(signal, input);
}

/** Same as validateForSignal for a Signal the caller has already read (it needed the size limit before reading the body). */
export function validateAgainstSignal(
  signal: ExchangeSignal,
  input: { mediaType: string; body: string; actorId: string },
): Extract<ValidateForSignal, { found: true }> {
  const result = validateSubmissionFormat(signal.submission, { mediaType: input.mediaType, body: input.body });
  const report = buildValidationReport(signal, result);
  // Actor-free product analytics: Signal id, outcome and traffic class only.
  void recordSignalLifecycle("submission_validated", {
    signal_id: signal.signal_id,
    signal_revision: signal.revision,
    publisher_domain: signal.publisher.domain,
    outcome: result.ok ? "valid" : "invalid",
    traffic_class: signalTrafficClass(input.actorId),
  });
  return { found: true, http_status: result.failure?.http_status ?? 200, report, submission_max_bytes: signal.submission.maximum_bytes };
}
