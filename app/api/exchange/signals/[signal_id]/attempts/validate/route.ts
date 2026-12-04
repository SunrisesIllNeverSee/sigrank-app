import { NextRequest, NextResponse } from "next/server";
import { requestIdentity } from "@/lib/exchange/server";
import { checkDistributedRateLimit } from "@/lib/infra/distributed-rate-limit";
import { resolveValidatedActor } from "@/lib/exchange/mcp-tools";
import {
  attemptRefusalBody,
  checkValidateRateLimit,
  notAcceptingBody,
  resolveValidationTarget,
  validateAgainstSignal,
  type ValidationTarget,
} from "@/lib/exchange/submission-validate-server";
import { maxValidationBodyBytes, VALIDATION_NOTICE } from "@/lib/exchange/submission-validation";

/**
 * POST /api/exchange/signals/{signal_id}/attempts/validate — dry-run a submission.
 *
 * Send the body you intend to submit, with its media type as Content-Type,
 * exactly as POST .../attempts/{attempt_id}/submit takes it. The response lists
 * each format check, the Signal revision and hash it checked against, and says
 * plainly that this is not verification. Nothing is created or stored: no
 * attempt, no submission and no Exchange record (a rate-limit counter and an
 * actor-free analytics event are still recorded). Status codes match what submit would
 * answer (200 valid, 400/413/415 invalid), and every body carries
 * `not_verification: true`.
 *
 * Without `?attempt_id=` the draft is for a new attempt, so the Signal must
 * accept new attempts now (published, not expired, attempt window open); if it
 * does not, the answer is 409 with `participation_reason` and no format check
 * runs. With `?attempt_id=` of one of the caller's own attempts still in
 * `created`, the body is checked against that attempt's pinned revision
 * whatever the Signal's lifecycle is now, the same rule submit applies.
 *
 * Limited per network address (before the key is checked) and to 60 calls per
 * hour per actor; both limiters are fail-closed.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ signal_id: string }> },
) {
  const { signal_id } = await params;
  const ip = requestIdentity(req);
  const notVerification = { not_verification: true, notice: VALIDATION_NOTICE };

  // Per-address limit first, before any key lookup, like submit.
  try {
    const rl = await checkDistributedRateLimit(["signal-validate-ip", ip], { windowMs: 60 * 60 * 1000, max: 120 }, true);
    if (!rl.ok) {
      return NextResponse.json(
        { error: "Rate limited", retry_after: rl.retryAfter, ...notVerification },
        { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
      );
    }
  } catch {
    return NextResponse.json({ error: "Validation is temporarily unavailable", ...notVerification }, { status: 503 });
  }

  const actor = await resolveValidatedActor(req, ip);
  if (!actor.ok) return NextResponse.json({ error: actor.error, ...notVerification }, { status: actor.status });

  let limit;
  try {
    limit = await checkValidateRateLimit(actor.actorId);
  } catch {
    return NextResponse.json({ error: "Validation is temporarily unavailable", ...notVerification }, { status: 503 });
  }
  if (limit.limited) {
    return NextResponse.json(
      { error: "Rate limited", retry_after: limit.retry_after, ...notVerification },
      { status: 429, headers: { "Retry-After": String(limit.retry_after) } },
    );
  }

  const attemptId = req.nextUrl.searchParams.get("attempt_id");
  let target: ValidationTarget;
  try {
    target = await resolveValidationTarget(signal_id, { actorId: actor.actorId, attemptId });
  } catch {
    return NextResponse.json({ error: "Validation is temporarily unavailable", ...notVerification }, { status: 503 });
  }
  if (target.kind === "not_found") return NextResponse.json({ error: "Signal not found", ...notVerification }, { status: 404 });
  if (target.kind === "not_accepting") {
    return NextResponse.json({ ...notAcceptingBody(target.signal, target.participation), ...notVerification }, { status: 409 });
  }
  if (target.kind === "attempt_not_found" || target.kind === "attempt_not_submittable") {
    return NextResponse.json(
      { ...attemptRefusalBody(target), ...notVerification },
      { status: target.kind === "attempt_not_found" ? 404 : 409 },
    );
  }
  const signal = target.signal;

  // The Signal's own size limit bounds what is read; nothing is parsed before the size check.
  let body: string;
  try {
    body = await readPrefix(req, maxValidationBodyBytes(signal.submission) + 1);
  } catch {
    return NextResponse.json({ error: "Could not read request body", ...notVerification }, { status: 400 });
  }

  const contentType = req.headers.get("content-type") ?? "";
  const validated = validateAgainstSignal(signal, { mediaType: contentType, body, actorId: actor.actorId }, target.context);
  return NextResponse.json(validated.report, {
    status: validated.http_status,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * Read at most `maxBytes` bytes and decode them. One byte past the cap is enough
 * to know the body is over the Signal's limit (a character is at most four
 * bytes), so an oversized body is never read in full or parsed.
 */
async function readPrefix(req: NextRequest, maxBytes: number): Promise<string> {
  const stream = req.body;
  if (!stream) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const room = maxBytes - total;
      const chunk = value.length > room ? value.subarray(0, room) : value;
      chunks.push(chunk);
      total += chunk.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder().decode(merged);
}
