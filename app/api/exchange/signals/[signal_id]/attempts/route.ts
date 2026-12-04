import { NextRequest, NextResponse } from "next/server";
import { createAttempt, getSignalParticipation, countActorAttempts, countConcurrentAttempts, getSignal } from "@/lib/exchange/signal-server";
import { PARTICIPATION_MESSAGES, SignalNotAcceptingError } from "@/lib/exchange/signal-eligibility";
import { logEncounter, requestIdentity } from "@/lib/exchange/server";
import { createHash } from "node:crypto";
import { resolveValidatedActor } from "@/lib/exchange/mcp-tools";
import { validatePreviousAttempt } from "@/lib/exchange/resubmission";
import { checkDistributedRateLimit, distributedRateLimitHeaders } from "@/lib/infra/distributed-rate-limit";

/**
 * POST /api/exchange/signals/{signal_id}/attempts — create an attempt (§10.2).
 *
 * Creates an attempt bound to the current published revision. The attempt
 * does not silently move to a later revision.
 *
 * Requirements:
 * - authenticated actor unless the signal explicitly permits anonymous attempts
 * - Idempotency-Key
 * - body digest
 * - signal still accepting attempts
 * - actor within attempt limits
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ signal_id: string }> },
) {
  const { signal_id } = await params;
  const ip = requestIdentity(req);
  const rl = await checkDistributedRateLimit(
    ["signal-attempt", ip],
    { windowMs: 60 * 60 * 1000, max: 30 },
    true, // fail-closed: sensitive write route
  );
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Rate limited" },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter), ...distributedRateLimitHeaders(rl, "signal-attempt") } },
    );
  }

  // Get the signal to check participation rules
  const signal = await getSignal(signal_id, { publicOnly: true });
  if (!signal) {
    return NextResponse.json(
      { error: "Signal not found" },
      { status: 404, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
    );
  }

  // Non-open eligibility requires an invitation/participant ACL, which is
  // not implemented on the public attempt ingress. Fail closed.
  if (signal.participation.eligibility !== "open") {
    return NextResponse.json({ error: "Signal participation is not open" }, { status: 403, headers: distributedRateLimitHeaders(rl, "signal-attempt") });
  }

  // Check if signal is accepting attempts
  const participation = await getSignalParticipation(signal_id);
  if (!participation.accepting_attempts) {
    return NextResponse.json(
      { error: "Signal is not accepting attempts", participation_reason: participation.reason, message: PARTICIPATION_MESSAGES[participation.reason] },
      { status: 409, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
    );
  }

  // Authentication: require authenticated actor unless anonymous_attempts is true.
  // The actor ID is derived from a credential validated via validateAgentKey
  // (invalid key → 401), preventing actor-ID spoofing.
  const actor = await resolveValidatedActor(req, ip);
  if (!actor.ok) return NextResponse.json({ error: actor.error }, { status: actor.status, headers: distributedRateLimitHeaders(rl, "signal-attempt") });
  const { actorKey, actorId } = actor;

  if (!signal.participation.anonymous_attempts && !actorKey) {
    return NextResponse.json(
      { error: "Authentication required — this signal does not accept anonymous attempts" },
      { status: 401, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
    );
  }

  const body = await req.json().catch(() => null);
  if (!body) {
    return NextResponse.json(
      { error: "Invalid JSON body" },
      { status: 400, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
    );
  }

  const idempotencyKey = req.headers.get("idempotency-key") ?? body.idempotency_key;
  if (!idempotencyKey) {
    return NextResponse.json(
      { error: "Idempotency-Key header or idempotency_key field required" },
      { status: 400, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
    );
  }

  // An attempt that follows up an earlier one must name your own attempt on this Signal.
  let previousAttemptId: string | undefined;
  if (body.previous_attempt_id !== undefined && body.previous_attempt_id !== null) {
    const previous = await validatePreviousAttempt({ previousAttemptId: body.previous_attempt_id, signalId: signal_id, actorId });
    if (!previous.ok) {
      return NextResponse.json(
        { outcome: previous.outcome, error: previous.error },
        { status: previous.status, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
      );
    }
    previousAttemptId = previous.previousAttemptId;
  }

  // Compute request hash for idempotency
  const requestHash = createHash("sha256").update(JSON.stringify(body)).digest("hex");

  // Check attempt limits
  const attemptCount = await countActorAttempts(signal_id, actorId);
  if (attemptCount >= signal.participation.maximum_attempts_per_actor) {
    return NextResponse.json(
      { error: "Maximum attempts per actor exceeded for this signal" },
      { status: 429, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
    );
  }

  // Check concurrent attempt limit (§6.1 / §10.2)
  const concurrentCount = await countConcurrentAttempts(signal_id, actorId);
  if (concurrentCount >= signal.participation.concurrent_attempts_per_actor) {
    return NextResponse.json(
      { error: `Concurrent attempt limit (${signal.participation.concurrent_attempts_per_actor}) exceeded for this signal. Withdraw or complete an existing attempt first.` },
      { status: 429, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
    );
  }

  try {
    const result = await createAttempt({
      signalId: signal_id,
      actorId,
      actorKeyId: actorKey ? `actor:${actorId}#2026` : `anonymous:${actorId}`,
      idempotencyKey,
      requestHash,
      declarations: body.declarations ?? {},
      previousAttemptId,
    });

    await logEncounter({
      targetDomain: signal.publisher.domain,
      endpoint: `/api/exchange/signals/${signal_id}/attempts`,
      req,
      method: "POST",
      result: "ok",
      metadata: { attempt_id: result.attempt_id, signal_revision: result.signal_revision },
    });

    return NextResponse.json(
      {
        attempt_id: result.attempt_id,
        signal_id: signal_id,
        signal_revision: result.signal_revision,
        signal_revision_hash: result.signal_revision_hash,
        status: result.status,
        ...(previousAttemptId ? { previous_attempt_id: previousAttemptId } : {}),
        note: "Attempt created. Submit your work via the submit endpoint. This attempt does not grant any authority.",
      },
      { status: 201, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
    );
  } catch (error) {
    if (error instanceof SignalNotAcceptingError) {
      // The write-time check refused after the pre-check passed (the Signal changed in between).
      return NextResponse.json(
        { error: "Signal is not accepting attempts", participation_reason: error.reason, message: PARTICIPATION_MESSAGES[error.reason] },
        { status: 409, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
      );
    }
    const message = error instanceof Error ? error.message : "Failed";
    const status = message.includes("Idempotency key reuse") ? 409 : message.includes("not available yet") ? 503 : 500;
    await logEncounter({
      targetDomain: signal.publisher.domain,
      endpoint: `/api/exchange/signals/${signal_id}/attempts`,
      req,
      method: "POST",
      result: status >= 500 ? "server_error" : "validation_error",
    });
    return NextResponse.json(
      { error: message },
      { status, headers: distributedRateLimitHeaders(rl, "signal-attempt") },
    );
  }
}
