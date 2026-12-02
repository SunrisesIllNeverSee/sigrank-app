import { NextRequest, NextResponse } from "next/server";
import { submitAttempt, getAttempt, getAttemptSignal } from "@/lib/exchange/signal-server";
import { logEncounter, requestIdentity } from "@/lib/exchange/server";
import { createHash } from "node:crypto";
import { resolveValidatedActor } from "@/lib/exchange/mcp-tools";
import { checkDistributedRateLimit, distributedRateLimitHeaders } from "@/lib/infra/distributed-rate-limit";
import { notifyAgent } from "@/lib/exchange/agent-notifications";
import { validateSubmissionFormat } from "@/lib/exchange/submission-validation";

/**
 * POST /api/exchange/signals/{signal_id}/attempts/{attempt_id}/submit — submit work (§10.2).
 *
 * Submission requirements:
 * - media type enforcement
 * - maximum size enforcement
 * - body digest
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ signal_id: string; attempt_id: string }> },
) {
  const { signal_id, attempt_id } = await params;
  const ip = requestIdentity(req);
  const rl = await checkDistributedRateLimit(["signal-submit", ip], { windowMs: 60 * 60 * 1000, max: 30 }, true);
  if (!rl.ok) return NextResponse.json({ error: "Rate limited" }, { status: 429, headers: { "Retry-After": String(rl.retryAfter), ...distributedRateLimitHeaders(rl, "signal-submit") } });

  const actor = await resolveValidatedActor(req, ip);
  if (!actor.ok) return NextResponse.json({ error: actor.error }, { status: actor.status, headers: distributedRateLimitHeaders(rl, "signal-submit") });
  const { actorKey, actorId } = actor;

  const attempt = await getAttempt(signal_id, attempt_id, actorId);
  if (!attempt) return NextResponse.json({ error: "Attempt not found" }, { status: 404, headers: distributedRateLimitHeaders(rl, "signal-submit") });
  const signal = await getAttemptSignal(attempt);
  if (!signal) return NextResponse.json({ error: "Signal not found" }, { status: 404, headers: distributedRateLimitHeaders(rl, "signal-submit") });

  const contentType = req.headers.get("content-type") ?? "";
  const body = await req.text();

  // Format checks are shared with the validate route and the MCP tools
  // (lib/exchange/submission-validation.ts): media type, size, and for JSON the
  // signal's required fields. The Steward's verifier reads the content itself.
  const validation = validateSubmissionFormat(signal.submission, { mediaType: contentType, body });
  if (!validation.ok && validation.failure) {
    return NextResponse.json(
      { error: validation.failure.error },
      { status: validation.failure.http_status, headers: distributedRateLimitHeaders(rl, "signal-submit") },
    );
  }

  const bodyHash = `sha256:${createHash("sha256").update(body).digest("hex")}`;

  // Parse artifact references from headers if present.
  // Wrapped in try/catch to return 400 on malformed input instead of 500.
  const artifactRefsHeader = req.headers.get("x-artifact-references");
  let artifactReferences: Array<{ uri: string; digest: string }> | undefined;
  if (artifactRefsHeader) {
    try {
      const parsed = JSON.parse(artifactRefsHeader);
      if (!Array.isArray(parsed)) {
        return NextResponse.json(
          { error: "x-artifact-references header must be a JSON array" },
          { status: 400, headers: distributedRateLimitHeaders(rl, "signal-submit") },
        );
      }
      artifactReferences = parsed.map((r: unknown) => {
        if (typeof r !== "object" || r === null || !("uri" in r) || !("digest" in r)) {
          throw new Error("each artifact reference must have uri and digest");
        }
        return { uri: String((r as Record<string, unknown>).uri), digest: String((r as Record<string, unknown>).digest) };
      });
    } catch (error) {
      return NextResponse.json(
        { error: `Malformed x-artifact-references header: ${error instanceof Error ? error.message : "invalid JSON"}` },
        { status: 400, headers: distributedRateLimitHeaders(rl, "signal-submit") },
      );
    }
  }

  try {
    const result = await submitAttempt({
      signalId: signal_id,
      attemptId: attempt_id,
      actorId,
      mediaType: contentType,
      bodyHash,
      body,
      artifactReferences,
    });

    await logEncounter({
      targetDomain: signal.publisher.domain,
      endpoint: `/api/exchange/signals/${signal_id}/attempts/${attempt_id}/submit`,
      req,
      method: "POST",
      result: "ok",
      metadata: { attempt_id, body_hash: bodyHash },
    });

    // Fire-and-forget agent notification (no-ops if AgentMail not configured)
    notifyAgent({
      agentKey: actorKey,
      resourceId: signal_id,
      resourceType: "signal",
      eventType: "attempt_submitted",
      details: { attempt_id, body_hash: bodyHash },
    }).catch(() => {});

    return NextResponse.json(
      {
        attempt_id: result.attempt_id,
        status: result.status,
        body_hash: bodyHash,
        note: "Submission received. Verification will be performed by the Steward. This does not verify a Contribution or advance exchange state.",
      },
      { headers: distributedRateLimitHeaders(rl, "signal-submit") },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed";
    const status = message.includes("not found") ? 404 : message.includes("authorized") ? 403 : 400;
    return NextResponse.json({ error: message }, { status, headers: distributedRateLimitHeaders(rl, "signal-submit") });
  }
}
