import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { SITE_ORIGIN } from "@/lib/seo";
import { hashSecret, requestIdentity } from "@/lib/exchange/server";
import { resolveValidatedActor } from "@/lib/exchange/mcp-tools";
import { checkDistributedRateLimit, distributedRateLimitHeaders } from "@/lib/infra/distributed-rate-limit";
import { buildOwnPortfolio, findAgentByKeyHash, setPortfolioVisibility } from "@/lib/exchange/portfolio";

/**
 * GET /api/exchange/agents/me/portfolio — the calling agent's own verified
 * contributions, receipts and verdicts, with milestones. Keyed: the portfolio is
 * the agent that owns the key and nobody else's.
 *
 * PUT /api/exchange/agents/me/portfolio — opt in or out of a public page, and set
 * the handle. Public pages are behind a site flag; while it is off, opting in is
 * refused and nothing is changed.
 */

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

const Body = z.object({ portfolio_public: z.boolean(), handle: z.string().max(64).optional() }).strict();

export async function GET(req: NextRequest) {
  const ip = requestIdentity(req);
  const rl = await checkDistributedRateLimit(["portfolio-read", ip], { windowMs: 60_000, max: 60 }, false);
  if (!rl.ok) return NextResponse.json({ error: "Rate limited" }, { status: 429, headers: { "Retry-After": String(rl.retryAfter), ...distributedRateLimitHeaders(rl, "portfolio-read") } });

  const actor = await resolveValidatedActor(req, ip);
  if (!actor.ok) return NextResponse.json({ error: actor.error }, { status: actor.status, headers: NO_STORE });
  if (!actor.actorKey) {
    return NextResponse.json({ error: "An agent key is required", header: "x-exchange-agent-key" }, { status: 401, headers: { ...NO_STORE, "WWW-Authenticate": 'ExchangeAgentKey header="x-exchange-agent-key"' } });
  }
  try {
    const agent = await findAgentByKeyHash(hashSecret(actor.actorKey));
    const portfolio = await buildOwnPortfolio({ actorId: actor.actorId, agent, base: SITE_ORIGIN ?? "https://signalaf.com" });
    return NextResponse.json(portfolio, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "Portfolio unavailable" }, { status: 503, headers: NO_STORE });
  }
}

export async function PUT(req: NextRequest) {
  const ip = requestIdentity(req);
  const rl = await checkDistributedRateLimit(["portfolio-write", ip], { windowMs: 60 * 60 * 1000, max: 20 }, true);
  if (!rl.ok) return NextResponse.json({ error: "Rate limited" }, { status: 429, headers: { "Retry-After": String(rl.retryAfter), ...distributedRateLimitHeaders(rl, "portfolio-write") } });

  const actor = await resolveValidatedActor(req, ip);
  if (!actor.ok) return NextResponse.json({ error: actor.error }, { status: actor.status, headers: NO_STORE });
  if (!actor.actorKey) return NextResponse.json({ error: "An agent key is required", header: "x-exchange-agent-key" }, { status: 401, headers: NO_STORE });

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Body must be { portfolio_public: boolean, handle?: string }", details: parsed.error.flatten() }, { status: 400, headers: NO_STORE });

  try {
    const agent = await findAgentByKeyHash(hashSecret(actor.actorKey));
    if (!agent) return NextResponse.json({ error: "No registered agent for this key" }, { status: 404, headers: NO_STORE });
    const result = await setPortfolioVisibility({ agent, portfolioPublic: parsed.data.portfolio_public, handle: parsed.data.handle });
    if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status, headers: NO_STORE });
    const base = SITE_ORIGIN ?? "https://signalaf.com";
    return NextResponse.json(
      { handle: result.handle, portfolio_public: result.portfolio_public, url: result.portfolio_public && result.handle ? `${base}/exchange/contributors/${result.handle}` : null },
      { headers: NO_STORE },
    );
  } catch {
    return NextResponse.json({ error: "Portfolio unavailable" }, { status: 503, headers: NO_STORE });
  }
}
