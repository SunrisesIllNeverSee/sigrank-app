import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authenticateCompany, normalizeDomain, requestIdentity } from "@/lib/exchange/server";
import { issueQualification, QualificationIssuanceError } from "@/lib/exchange/signal-server";
import { qualificationSigningReady } from "@/lib/exchange/qualification-signing";
import { checkDistributedRateLimit, distributedRateLimitHeaders } from "@/lib/infra/distributed-rate-limit";

const bodySchema = z.object({
  attempt_id: z.string().min(1).max(200),
  verification_id: z.string().min(1).max(200),
}).strict();

/** Explicit Steward decision after verification; no participant-controlled scope,
 * issuer, expiry, signature, actor, or revision. Not an MCP mutation tool. */
export async function POST(req: NextRequest) {
  const headers = { "Cache-Control": "private, no-store" };
  const domain = req.headers.get("x-exchange-domain");
  const key = req.headers.get("x-exchange-company-key");
  if (!domain || !key) return NextResponse.json({ error: "Steward credentials required" }, { status: 401, headers });
  let normalized: string;
  try {
    normalized = normalizeDomain(domain);
  } catch {
    return NextResponse.json({ error: "Invalid x-exchange-domain" }, { status: 400, headers });
  }
  try {
    const rl = await checkDistributedRateLimit(["signal-qualification", normalized, requestIdentity(req)], { windowMs: 60_000, max: 30 }, true);
    const rateHeaders = { ...headers, ...distributedRateLimitHeaders(rl, "signal-qualification") };
    if (!rl.ok) return NextResponse.json({ error: "Rate limited" }, { status: 429, headers: rateHeaders });
    if (!await authenticateCompany(normalized, key)) return NextResponse.json({ error: "Not authorized" }, { status: 403, headers });
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid qualification request" }, { status: 400, headers });
    if (!qualificationSigningReady()) return NextResponse.json({ error: "Qualification signing unavailable" }, { status: 503, headers });
    const result = await issueQualification({ attemptId: parsed.data.attempt_id, verificationId: parsed.data.verification_id, issuerDomain: normalized });
    return NextResponse.json({ ...result, authoritative_exchange_state_advanced: false, commitment_created: false, authorization_granted: false }, { status: result.idempotent_replay ? 200 : 201, headers });
  } catch (error) {
    if (error instanceof QualificationIssuanceError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    return NextResponse.json({ error: "Qualification issuance failed" }, { status: 500, headers });
  }
}
