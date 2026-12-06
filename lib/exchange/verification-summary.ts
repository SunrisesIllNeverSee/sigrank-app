/**
 * lib/exchange/verification-summary.ts — the contributor-facing part of a
 * verification result. Shared by the verdict notice, the receipt and the
 * resubmission block, so they report the same thing.
 */

const MAX_CHECKS = 50;
const MAX_TEXT = 500;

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

