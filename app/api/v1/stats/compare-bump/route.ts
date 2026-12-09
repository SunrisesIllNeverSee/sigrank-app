import { NextResponse, type NextRequest } from "next/server";
import { enforceRouteLimit } from "@/lib/infra/route-rate-limit";
import { bumpComparisonsRan } from "@/lib/board/queries";
import { getSupabaseService } from "@/lib/infra/supabase/server";
import { bumpCompareIdempotently, readCompareBody } from "@/lib/infra/compare-idempotency";

/**
 * POST /api/v1/stats/compare-bump — increments the "comparisons_ran" site
 * counter. Called client-side by TrackCompareView when both operands are
 * user-chosen (not the default landing). Fire-and-forget; errors are swallowed
 * by bumpComparisonsRan itself.
 *
 * This was previously done server-side in the /compare page (with headers()
 * prefetch detection), but moved to a client-side API call so the /compare
 * page can be ISR (no headers() = no dynamic rendering).
 *
 * Optional Idempotency-Key: a keyed request bumps the counter at most once per
 * key for 24 hours (replays return the same 200 with Idempotency-Replayed: true;
 * the same key with different body bytes is 409). Keyed requests answer 503 until
 * migration 0070 is applied; unkeyed requests keep the original behavior.
 */
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const limited = await enforceRouteLimit(req, "compare-bump", { windowMs: 60 * 1000, max: 20 });
  if (limited) return limited;
  const key = req.headers.get("idempotency-key");
  if (key !== null) {
    let body: Uint8Array | null;
    try { body = await readCompareBody(req); }
    catch { return NextResponse.json({ error: "invalid_request_body" }, { status: 400 }); }
    if (body === null) return NextResponse.json({ error: "request_body_too_large" }, { status: 413 });
    const result = await bumpCompareIdempotently(getSupabaseService(), key, body);
    if (result.status !== 200) {
      return NextResponse.json({ error: result.error }, {
        status: result.status,
        headers: { "Cache-Control": "no-store", ...(result.status === 503 ? { "Retry-After": "60" } : {}) },
      });
    }
    return NextResponse.json({ ok: true }, {
      headers: { "Cache-Control": "no-store", "Idempotency-Replayed": String(result.replayed) },
    });
  }
  await bumpComparisonsRan();
  return NextResponse.json({ ok: true });
}
