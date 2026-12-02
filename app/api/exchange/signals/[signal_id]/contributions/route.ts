import { NextRequest, NextResponse } from "next/server";
import { getSignal } from "@/lib/exchange/signal-server";
import { getPublicVerifiedContributions } from "@/lib/exchange/contribution-return";
import { checkDistributedRateLimit, distributedRateLimitHeaders } from "@/lib/infra/distributed-rate-limit";

/**
 * GET /api/exchange/signals/{signal_id}/contributions — public credit for a Signal.
 * Lists passed (Steward-verified) attempts by attempt id, verified date and revision.
 * No actor ids, keys or submission bodies. Kept separate from the Signal detail so
 * the published revision body and its revision hash never change after publication.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ signal_id: string }> },
) {
  const { signal_id } = await params;
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const rl = await checkDistributedRateLimit(["signal-contributions", ip], { windowMs: 60_000, max: 60 }, false);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Rate limited", retry_after: rl.retryAfter },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter), ...distributedRateLimitHeaders(rl, "signal-contributions") } },
    );
  }
  try {
    const signal = await getSignal(signal_id, { publicOnly: true });
    if (!signal) {
      return NextResponse.json({ error: "Signal not found" }, { status: 404, headers: distributedRateLimitHeaders(rl, "signal-contributions") });
    }
    const verified_contributions = await getPublicVerifiedContributions(signal.signal_id);
    return NextResponse.json(
      { signal_id: signal.signal_id, verified_contributions },
      { headers: { "Cache-Control": "public, max-age=60", ...distributedRateLimitHeaders(rl, "signal-contributions") } },
    );
  } catch {
    return NextResponse.json({ error: "Contributions are temporarily unavailable" }, { status: 503, headers: { "Cache-Control": "no-store", ...distributedRateLimitHeaders(rl, "signal-contributions") } });
  }
}
