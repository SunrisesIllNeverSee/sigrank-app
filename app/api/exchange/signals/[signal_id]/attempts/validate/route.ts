import { NextRequest, NextResponse } from "next/server";
import { getSignal } from "@/lib/exchange/signal-server";
import { requestIdentity } from "@/lib/exchange/server";
import { resolveValidatedActor } from "@/lib/exchange/mcp-tools";
import { checkValidateRateLimit, validateAgainstSignal } from "@/lib/exchange/submission-validate-server";
import { maxValidationBodyBytes, VALIDATION_NOTICE } from "@/lib/exchange/submission-validation";

/**
 * POST /api/exchange/signals/{signal_id}/attempts/validate — dry-run a submission.
 *
 * Send the body you intend to submit, with its media type as Content-Type,
 * exactly as POST .../attempts/{attempt_id}/submit takes it. The response lists
 * each format check, the Signal revision and hash it checked against, and says
 * plainly that this is not verification. Nothing is created or stored: no
 * attempt, no submission, no log row. Status codes match what submit would
 * answer (200 valid, 400/413/415 invalid), and every body carries
 * `not_verification: true`.
 *
 * Limited to 60 calls per hour per actor; the limiter is fail-closed.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ signal_id: string }> },
) {
  const { signal_id } = await params;
  const ip = requestIdentity(req);
  const notVerification = { not_verification: true, notice: VALIDATION_NOTICE };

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

  const signal = await getSignal(signal_id, { publicOnly: true }).catch(() => null);
  if (!signal) return NextResponse.json({ error: "Signal not found", ...notVerification }, { status: 404 });

  // The Signal's own size limit bounds what is read; nothing is parsed before the size check.
  let body: string;
  try {
    body = await readPrefix(req, maxValidationBodyBytes(signal.submission) + 1);
  } catch {
    return NextResponse.json({ error: "Could not read request body", ...notVerification }, { status: 400 });
  }

  const contentType = req.headers.get("content-type") ?? "";
  const validated = validateAgainstSignal(signal, { mediaType: contentType, body, actorId: actor.actorId });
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
