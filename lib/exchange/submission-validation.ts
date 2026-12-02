/**
 * lib/exchange/submission-validation.ts — the one place a Signal attempt
 * submission is checked for format.
 *
 * Submit (HTTP and MCP) and validate (HTTP and MCP) all call
 * validateSubmissionFormat, so a submission that validates is a submission
 * that submit's format checks accept. These are format checks only: media type,
 * size, and, for JSON, that the body is an object carrying the Signal's
 * required fields. They never read the content for correctness. Verification
 * of content is the Steward's, and a passing format check is not a verdict.
 *
 * Pure and side-effect free: no database, no network, no logging.
 */

import type { ExchangeSignal } from "@/lib/exchange-gateway/src/signal-types";

export type FormatCheckId = "media_type" | "size" | "json_syntax" | "json_object" | "required_fields";
export type FormatCheckStatus = "passed" | "failed" | "not_run" | "skipped";

export interface FormatCheck {
  check: FormatCheckId;
  status: FormatCheckStatus;
  detail?: string;
}

export interface SubmissionFailure {
  /** Outcome name used by the MCP tools. */
  outcome: "unsupported_media_type" | "payload_too_large" | "invalid";
  /** Status the HTTP route answers with. */
  http_status: 415 | 413 | 400;
  error: string;
  missing_fields?: string[];
}

export interface SubmissionValidation {
  ok: boolean;
  failure?: SubmissionFailure;
  format_checks: FormatCheck[];
  /** False when the body was not JSON, so nothing beyond media type and size was inspected. */
  structure_checks_ran: boolean;
}

type SubmissionRules = Pick<ExchangeSignal["submission"], "accepted_media_types" | "maximum_bytes" | "required_fields">;

const CHECK_ORDER: FormatCheckId[] = ["media_type", "size", "json_syntax", "json_object", "required_fields"];

export function validateSubmissionFormat(
  rules: SubmissionRules,
  input: { mediaType: string; body: string },
): SubmissionValidation {
  const status = new Map<FormatCheckId, FormatCheck>();
  const record = (check: FormatCheckId, s: FormatCheckStatus, detail?: string) => status.set(check, { check, status: s, ...(detail ? { detail } : {}) });
  const finish = (failure?: SubmissionFailure, structure = false): SubmissionValidation => ({
    ok: !failure,
    ...(failure ? { failure } : {}),
    // Anything not reached keeps an explicit status so callers never infer a pass.
    format_checks: CHECK_ORDER.map((id) => status.get(id) ?? { check: id, status: "not_run" as const }),
    structure_checks_ran: structure,
  });

  const accepted = rules.accepted_media_types.some((mt) => input.mediaType.includes(mt));
  if (!accepted) {
    const error = `Unsupported media type. Accepted: ${rules.accepted_media_types.join(", ")}`;
    record("media_type", "failed", error);
    return finish({ outcome: "unsupported_media_type", http_status: 415, error });
  }
  record("media_type", "passed");

  if (input.body.length > rules.maximum_bytes) {
    const error = `Submission exceeds maximum size of ${rules.maximum_bytes} bytes`;
    record("size", "failed", error);
    return finish({ outcome: "payload_too_large", http_status: 413, error });
  }
  record("size", "passed");

  // Only JSON submissions are inspected further. For any other media type the
  // Steward's verifier reads the content, and nothing here has looked at it.
  const isJson = input.mediaType.includes("application/json");
  if (!isJson || rules.required_fields.length === 0) {
    const skipped = isJson ? "This Signal lists no required fields." : "Not JSON: no content checks ran.";
    record("json_syntax", "skipped", skipped);
    record("json_object", "skipped", skipped);
    record("required_fields", "skipped", skipped);
    return finish(undefined, false);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.body);
  } catch {
    const error = "Submission body is not valid JSON despite application/json media type";
    record("json_syntax", "failed", error);
    return finish({ outcome: "invalid", http_status: 400, error }, true);
  }
  record("json_syntax", "passed");

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    const error = "Submission body must be a JSON object";
    record("json_object", "failed", error);
    return finish({ outcome: "invalid", http_status: 400, error }, true);
  }
  record("json_object", "passed");

  const missing = rules.required_fields.filter((field) => !(field in (parsed as Record<string, unknown>)));
  if (missing.length > 0) {
    const error = `Submission missing required fields: ${missing.join(", ")}`;
    record("required_fields", "failed", error);
    return finish({ outcome: "invalid", http_status: 400, error, missing_fields: missing }, true);
  }
  record("required_fields", "passed");
  return finish(undefined, true);
}

/** Plain wording attached to every validation response. */
export const VALIDATION_NOTICE =
  "This is a format check only. It is not verification: it does not read your work for correctness, " +
  "creates no attempt, and says nothing about what the Steward will decide.";

export const STRUCTURE_ONLY_NOTICE = "Required fields were checked for presence only. The content itself was not read.";

export const NO_CONTENT_CHECKS_NOTICE = "No content checks ran: the submission is not JSON, so only media type and size were checked.";

/**
 * Hard ceiling on bytes read for a validate request body. A character is at
 * most four UTF-8 bytes, so this reads everything the character-based size
 * check could accept and stops at once for anything larger.
 */
export function maxValidationBodyBytes(rules: Pick<SubmissionRules, "maximum_bytes">): number {
  return rules.maximum_bytes * 4;
}

export interface ValidationReport {
  valid: boolean;
  not_verification: true;
  notice: string;
  signal_id: string;
  revision_checked: number;
  revision_hash_checked: string;
  revision_note: string;
  format_checks: FormatCheck[];
  error?: string;
  missing_fields?: string[];
  structure_checks_ran: boolean;
  content_checks_ran: false;
  content_notice: string;
  next_action: { tool: string; reason: string };
}

/** The validation response, shared by the HTTP route and the MCP tool. */
export function buildValidationReport(
  signal: Pick<ExchangeSignal, "signal_id" | "revision" | "revision_hash">,
  result: SubmissionValidation,
): ValidationReport {
  return {
    valid: result.ok,
    not_verification: true,
    notice: VALIDATION_NOTICE,
    signal_id: signal.signal_id,
    revision_checked: signal.revision,
    revision_hash_checked: signal.revision_hash,
    revision_note: "Compare revision_hash_checked with the revision hash pinned on your attempt. Submit checks the attempt's pinned revision, so a Signal revised since you opened the attempt can validate here and still fail at submit.",
    format_checks: result.format_checks,
    ...(result.failure ? { error: result.failure.error } : {}),
    ...(result.failure?.missing_fields ? { missing_fields: result.failure.missing_fields } : {}),
    structure_checks_ran: result.structure_checks_ran,
    content_checks_ran: false,
    content_notice: result.structure_checks_ran ? STRUCTURE_ONLY_NOTICE : NO_CONTENT_CHECKS_NOTICE,
    next_action: result.ok
      ? { tool: "exchange_submit_attempt", reason: "Create an attempt if you have not, then submit the same body. The Steward verifies it independently." }
      : { tool: "exchange_validate_submission", reason: "Fix the failed checks and validate again. Validation creates nothing and costs no attempt." },
  };
}
