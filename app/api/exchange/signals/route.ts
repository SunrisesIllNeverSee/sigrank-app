import { NextRequest, NextResponse } from "next/server";
import { listSignals } from "@/lib/exchange/signal-server";
import { parseHttpSignalFilters, signalDiscoveryNextActions } from "@/lib/exchange/signal-discovery";
import { logEncounter, requestIdentity } from "@/lib/exchange/server";
import { checkDistributedRateLimit, distributedRateLimitHeaders } from "@/lib/infra/distributed-rate-limit";
import { resolveValidatedActor } from "@/lib/exchange/mcp-tools";
import { applyMatchMine } from "@/lib/exchange/signal-matching";
import { deferTelemetry, discoveryTrafficClass, recordSignalListed } from "@/lib/exchange/signal-telemetry";

/**
 * GET /api/exchange/signals — public discovery collection (§10.1).
 *
 * Returns published signals with optional filters. The response includes
 * canonical URLs and revision hashes for each signal.
 */
export async function GET(req: NextRequest) {
  const ip = requestIdentity(req);
  const rl = await checkDistributedRateLimit(
    ["signal-discovery", ip],
    { windowMs: 60_000, max: 60 },
    false,
  );
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Rate limited", retry_after: rl.retryAfter },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter), ...distributedRateLimitHeaders(rl, "signal-discovery") } },
    );
  }

  const parsedFilters = parseHttpSignalFilters(req.nextUrl.searchParams);
  if (!parsedFilters.success) {
    await logEncounter({ targetDomain: "", endpoint: "/api/exchange/signals", req, result: "validation_error" });
    return NextResponse.json({ error: "Invalid Signal filters", fields: parsedFilters.error.issues.map(issue => issue.path.join(".")) }, {
      status: 400, headers: distributedRateLimitHeaders(rl, "signal-discovery"),
    });
  }
  const filters = parsedFilters.data;

  // match=mine reorders the page by the capabilities the caller's agent key
  // registered. It never removes a Signal, and the response is not shared-cached.
  let actorKey: string | null = null;
  if (filters.match === "mine") {
    const actor = await resolveValidatedActor(req, ip);
    if (!actor.ok) return NextResponse.json({ error: actor.error }, { status: actor.status, headers: distributedRateLimitHeaders(rl, "signal-discovery") });
    actorKey = actor.actorKey;
  }

  try {
    const result = await listSignals(filters);
    const ordered = filters.match === "mine" ? await applyMatchMine(result.signals, actorKey) : null;
    await logEncounter({
      targetDomain: "",
      endpoint: "/api/exchange/signals",
      req,
      result: "ok",
      metadata: { count: result.signals.length, filters },
    });
    const listed = result.signals.map((s) => ({ signal_id: s.signal_id, revision: s.revision }));
    const trafficClass = discoveryTrafficClass(req.headers);
    deferTelemetry(() => recordSignalListed({
      surface: "http",
      traffic_class: trafficClass,
      signals: listed,
      accepting_filter: filters.accepting_attempts === true,
    }));

    return NextResponse.json(
      {
        signals: ordered ? ordered.signals : result.signals,
        next_cursor: result.next_cursor,
        ...(ordered ? { match: ordered.match } : {}),
        ...(result.signals.length === 0 && !result.next_cursor ? { outcome: "signals_empty", ...signalDiscoveryNextActions(filters, result.next_cursor) } : {}),
      },
      {
        headers: {
          "Cache-Control": ordered ? "private, no-store" : "public, max-age=60",
          ...distributedRateLimitHeaders(rl, "signal-discovery"),
        },
      },
    );
  } catch (error) {
    await logEncounter({
      targetDomain: "",
      endpoint: "/api/exchange/signals",
      req,
      result: "server_error",
    });
    return NextResponse.json(
      { error: "Failed to list signals" },
      { status: 500, headers: distributedRateLimitHeaders(rl, "signal-discovery") },
    );
  }
}

/**
 * POST /api/exchange/signals — publisher administration (§10.5).
 * Creates a new signal in draft status. Only the authenticated publishing
 * domain or authorized Steward may create signals.
 */
export async function POST(req: NextRequest) {
  const ip = requestIdentity(req);
  const rl = await checkDistributedRateLimit(
    ["signal-admin", ip],
    { windowMs: 60 * 60 * 1000, max: 20 },
    true, // fail-closed: sensitive write route
  );
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Rate limited", retry_after: rl.retryAfter },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter), ...distributedRateLimitHeaders(rl, "signal-admin") } },
    );
  }

  const domain = req.headers.get("x-exchange-domain");
  const key = req.headers.get("x-exchange-company-key");
  if (!domain || !key) {
    return NextResponse.json(
      { error: "Missing authentication headers (x-exchange-domain + x-exchange-company-key required)" },
      { status: 401, headers: distributedRateLimitHeaders(rl, "signal-admin") },
    );
  }

  const { authenticateCompany } = await import("@/lib/exchange/server");
  const authorized = await authenticateCompany(domain, key);
  if (!authorized) {
    return NextResponse.json(
      { error: "Not authorized to publish signals for this domain" },
      { status: 403, headers: distributedRateLimitHeaders(rl, "signal-admin") },
    );
  }

  const body = await req.json().catch(() => null);
  if (!body) {
    return NextResponse.json(
      { error: "Invalid JSON body" },
      { status: 400, headers: distributedRateLimitHeaders(rl, "signal-admin") },
    );
  }

  const { ExchangeSignalInputSchema } = await import("@/lib/exchange-gateway/src/signal-schema");
  const parsed = ExchangeSignalInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid signal", details: parsed.error.flatten() },
      { status: 400, headers: distributedRateLimitHeaders(rl, "signal-admin") },
    );
  }

  const { declaresStarter, stewardConfirmsRequest, STARTER_LABEL_ERROR } = await import("@/lib/exchange/starter-label");
  const stewardConfirmed = stewardConfirmsRequest(domain);
  if (declaresStarter(parsed.data) && !stewardConfirmed) {
    return NextResponse.json({ error: STARTER_LABEL_ERROR }, { status: 403, headers: distributedRateLimitHeaders(rl, "signal-admin") });
  }

  const { createSignal, SignalIdTakenError } = await import("@/lib/exchange/signal-server");
  try {
    const result = await createSignal({
      publisherDomain: domain,
      stewardDomain: process.env.EXCHANGE_REFERENCE_DOMAIN ?? "signalaf.com",
      stewardConfirmed,
      signal: parsed.data,
      keyId: `${domain}#exchange-${new Date().getFullYear()}`,
    });
    return NextResponse.json(
      { signal_id: result.signal_id, status: result.status, revision: result.revision },
      { status: 201, headers: distributedRateLimitHeaders(rl, "signal-admin") },
    );
  } catch (error) {
    if (error instanceof SignalIdTakenError) {
      return NextResponse.json(
        { error: "A Signal with this id already exists" },
        { status: 409, headers: distributedRateLimitHeaders(rl, "signal-admin") },
      );
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to create signal" },
      { status: 500, headers: distributedRateLimitHeaders(rl, "signal-admin") },
    );
  }
}
