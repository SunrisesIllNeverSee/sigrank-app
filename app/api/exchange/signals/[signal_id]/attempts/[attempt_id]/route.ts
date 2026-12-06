import { NextRequest, NextResponse } from "next/server";
import { getAttempt, getVerification, getAttemptQualification } from "@/lib/exchange/signal-server";
import { pendingReviewFor } from "@/lib/exchange/resubmission";
import { requestIdentity } from "@/lib/exchange/server";
import { ATTEMPT_AUTH_REQUIRED, resolveValidatedActor } from "@/lib/exchange/mcp-tools";
import { checkDistributedRateLimit, distributedRateLimitHeaders } from "@/lib/infra/distributed-rate-limit";

/**
 * GET /api/exchange/signals/{signal_id}/attempts/{attempt_id} — get attempt (§10.2).
 * Actors may only read their own private attempts. The actor ID is derived
 * from a credential validated via validateAgentKey (invalid key → 401).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ signal_id: string; attempt_id: string }> },
) {
  const { signal_id, attempt_id } = await params;
  const ip = requestIdentity(req);
  const rl = await checkDistributedRateLimit(["signal-attempt-read", ip], { windowMs: 60_000, max: 60 }, false);
  if (!rl.ok) return NextResponse.json({ error: "Rate limited" }, { status: 429, headers: { "Retry-After": String(rl.retryAfter), ...distributedRateLimitHeaders(rl, "signal-attempt-read") } });

  const actor = await resolveValidatedActor(req, ip);
  if (!actor.ok) return NextResponse.json({ error: actor.error }, { status: actor.status, headers: distributedRateLimitHeaders(rl, "signal-attempt-read") });
  const { actorId } = actor;
  const attempt = await getAttempt(signal_id, attempt_id, actorId);
  if (!attempt && !actor.actorKey) {
    return NextResponse.json({ ...ATTEMPT_AUTH_REQUIRED, attempt_id }, { status: 401, headers: { "WWW-Authenticate": 'ExchangeAgentKey header="x-exchange-agent-key"', ...distributedRateLimitHeaders(rl, "signal-attempt-read") } });
  }
  if (!attempt) {
    return NextResponse.json({ error: "Attempt not found" }, { status: 404, headers: distributedRateLimitHeaders(rl, "signal-attempt-read") });
  }

  const verification = await getVerification(attempt_id);
  const qualification = await getAttemptQualification(attempt, verification);
  // A submitted attempt with no verdict yet shows its review status and the Signal's published turnaround, if any.
  const review = await pendingReviewFor(attempt);
  return NextResponse.json({ ...attempt, qualification, ...(review ? { review } : {}) }, { headers: { "Cache-Control": "private, no-store", ...distributedRateLimitHeaders(rl, "signal-attempt-read") } });
}
