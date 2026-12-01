/**
 * app/api/indexnow/route.ts — IndexNow protocol endpoint.
 *
 * IndexNow is the open protocol (used by Bing, Yandex, Seznam, Naver) for
 * instant URL submission. When a page materially changes, POST the URL here
 * and this route forwards to the IndexNow API. Google doesn't use IndexNow —
 * do not treat this as a Google indexing channel.
 *
 * The IndexNow key is a static file served at /indexnow-key.txt — IndexNow
 * verifies ownership by fetching it from the site root. The key itself is
 * public by design; the SUBMISSION endpoint is the protected surface.
 *
 * Security contract (SEARCH-RECOVERY J):
 *   - Auth: Authorization: Bearer <INDEXNOW_SUBMIT_SECRET>, falling back to
 *     CRON_SECRET so deploy/cron jobs can call it. Neither set → 500 (loud).
 *     There is intentionally no anonymous path — this endpoint is invoked by
 *     deployment tooling, not the public.
 *     DEPLOY NOTE: INDEXNOW_SUBMIT_SECRET must be provisioned in the Vercel
 *     env before first use (else the route 500s). Any external caller —
 *     including the `indexnow` MCP in AGENTS.md — must present the bearer
 *     token; anonymous POSTs now 401 by design.
 *   - Origin allowlist: every submitted URL must have origin === SITE_ORIGIN.
 *     Any cross-origin entry rejects the whole batch (400).
 *   - No key override: the request can no longer supply `key`. The payload
 *     always uses the key that /indexnow-key.txt serves.
 *   - Dedupe + cap: URLs are deduplicated and capped at MAX_URLS per call.
 *   - Rate limit: MAX_CALLS per RATE_WINDOW per warm instance (best-effort
 *     on serverless — the auth gate is the real boundary).
 *
 * Usage (deploy-time):
 *   curl -X POST /api/indexnow \
 *     -H "Authorization: Bearer $INDEXNOW_SUBMIT_SECRET" \
 *     -d '{"urls":["https://signalaf.com/methodology"]}'
 */

import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { SITE_ORIGIN } from "@/lib/seo";
import { getIndexableOperatorRows } from "@/lib/board";
import { BOARD_WINDOWS } from "@/lib/board/windows";
import {
  buildIntendedUrlSet,
  isIndexNowEnabled,
  submitIndexNow,
} from "@/lib/indexnow";

export const dynamic = "force-dynamic";

// Per-call cap (lib/indexnow also enforces a per-run cap and a per-day budget).
const MAX_URLS = 100;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_CALLS_PER_WINDOW = 6;

// Best-effort per-instance rate limiting (serverless warm-instance state).
const recentCalls: number[] = [];

function isAuthorized(req: NextRequest): { ok: boolean; status: number; error?: string } {
  const secret = process.env.INDEXNOW_SUBMIT_SECRET ?? process.env.CRON_SECRET;
  if (!secret) {
    return {
      ok: false,
      status: 500,
      error: "INDEXNOW_SUBMIT_SECRET/CRON_SECRET unset — cannot verify request",
    };
  }
  // Byte-length pre-check (not string length — a multibyte char at matching
  // string length produces different byte lengths and would throw).
  const provided = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  const same =
    provided.length === expected.length && timingSafeEqual(provided, expected);
  if (!same) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  return { ok: true, status: 200 };
}

export async function POST(req: NextRequest) {
  const auth = isAuthorized(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  // Dry-run (INDEXNOW_ENABLED unset) sends nothing, so it neither consumes nor
  // is blocked by a rate-limit slot. Only real submissions count.
  const enabled = isIndexNowEnabled();
  const now = Date.now();
  while (recentCalls.length && now - recentCalls[0] > RATE_WINDOW_MS) {
    recentCalls.shift();
  }
  if (enabled && recentCalls.length >= MAX_CALLS_PER_WINDOW) {
    console.warn("[indexnow] rate-limited submission attempt");
    return NextResponse.json(
      { error: "Rate limit exceeded — submit only materially changed URLs" },
      { status: 429 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const raw = Array.isArray(body.urls)
    ? body.urls.filter((u) => typeof u === "string")
    : [];
  if (raw.length === 0) {
    return NextResponse.json({ error: "No URLs provided" }, { status: 400 });
  }

  // Origin allowlist — every URL must be exactly SITE_ORIGIN. One bad entry
  // fails the batch loudly so a misconfigured caller can't silently push junk.
  const siteOrigin = new URL(SITE_ORIGIN).origin;
  const invalid = raw.filter((u) => {
    try {
      return new URL(u).origin !== siteOrigin;
    } catch {
      return true;
    }
  });
  if (invalid.length > 0) {
    console.warn(`[indexnow] rejected ${invalid.length} non-origin URLs`);
    return NextResponse.json(
      { error: `Rejected ${invalid.length} URL(s) not on ${siteOrigin}` },
      { status: 400 },
    );
  }

  // Dedupe + cap. Normalize before dedupe so `…/x` vs `…/x/` and host-case
  // variants don't count as distinct submissions (origin is already
  // allowlist-verified, so only path casing can differ legitimately).
  const normalized = raw.map((u) => {
    const parsed = new URL(u);
    const path = parsed.pathname.replace(/\/+$/, "") || "/";
    return `${parsed.origin}${path}${parsed.search}`;
  });
  const unique = [...new Set(normalized)];
  const urls = unique.slice(0, MAX_URLS);

  if (enabled) recentCalls.push(now);

  try {
    // Intended set = promoted routes + claimed index-eligible profiles (IndexNow
    // reaches Bing/Yandex, not Google, so it is not the Google sitemap). The
    // profile rows come from a bounded, 5-minute-cached query and are only
    // fetched when a /user/ URL was actually submitted; a data failure degrades
    // to the static set, never to "allow everything".
    let rows: Awaited<ReturnType<typeof getIndexableOperatorRows>> = [];
    if (urls.some((u) => new URL(u).pathname.startsWith("/user/"))) {
      try {
        rows = await getIndexableOperatorRows();
      } catch {
        /* static set only */
      }
    }
    const intended = buildIntendedUrlSet(
      SITE_ORIGIN,
      BOARD_WINDOWS.map((w) => w.slug),
      rows,
    );
    // Dry-run unless INDEXNOW_ENABLED=true: nothing is sent by default.
    const result = await submitIndexNow(urls, { origin: SITE_ORIGIN, intended, enabled });
    console.log(
      `[indexnow] ${result.mode}: ${result.urls.length} URL(s), ${result.rejected.length} rejected, status ${result.status ?? "n/a"}`,
    );

    return NextResponse.json(
      {
        mode: result.mode,
        networkCall: result.networkCall,
        status: result.status ?? null,
        ok: result.ok ?? null,
        submitted: result.networkCall ? result.urls.length : 0,
        wouldSubmit: result.urls,
        rejected: result.rejected,
        deduped: raw.length - unique.length + result.deduped,
        // Caller-visible so a >MAX_URLS batch can't silently drop URLs.
        dropped: unique.length - urls.length + result.overRunCap + result.overDayCap,
        truncated: unique.length > MAX_URLS,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    console.error("[indexnow] submission failed:", (e as Error).message);
    return NextResponse.json(
      { error: "IndexNow submission failed" },
      { status: 502 },
    );
  }
}
