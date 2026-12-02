import "server-only";

/**
 * lib/exchange/signal-feed.ts — the opportunity feed: Signals that are open for
 * attempts, newest published first, as JSON Feed 1.1 and Atom.
 *
 * It reads through listSignals with its existing filters (accepting_attempts,
 * published_after, capability), so "open" means exactly what the list endpoint
 * and the attempt routes mean by it: published, not expired, still accepting
 * attempts. Read-only. Nothing here creates an obligation.
 */

import { checkDistributedRateLimit } from "@/lib/infra/distributed-rate-limit";
import { createHash } from "node:crypto";
import { z } from "zod";
import { CAPABILITY_PATTERN } from "@/lib/exchange-gateway/src/signal-schema";
import type { ExchangeSignal } from "@/lib/exchange-gateway/src/signal-types";
import { listSignals } from "./signal-server";
import { requestIdentity } from "./server";
import type { NextRequest } from "next/server";

export const FEED_DEFAULT_LIMIT = 20;
export const FEED_MAX_LIMIT = 50;

const timestamp = z.string().min(10).max(64).refine((v) => /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(v) && Number.isFinite(Date.parse(v)), "Use an ISO 8601 date or timestamp");

const FeedParams = z.object({
  capability: z.string().trim().toLowerCase().regex(CAPABILITY_PATTERN, "capability uses lowercase letters, digits, dot, underscore and hyphen (up to 64 characters)").optional(),
  published_after: timestamp.optional(),
  limit: z.number().int().min(1).max(FEED_MAX_LIMIT).optional(),
});

/** Reads only the parameters the feed knows. Unknown parameters (cache busters, tracking) are ignored. */
export function parseFeedParams(params: URLSearchParams) {
  const raw: Record<string, unknown> = {};
  for (const key of ["capability", "published_after"]) if (params.has(key)) raw[key] = params.get(key);
  if (params.has("limit")) {
    const limit = params.get("limit")!;
    raw.limit = /^\d+$/.test(limit) ? Number(limit) : limit;
  }
  return FeedParams.safeParse(raw);
}

export type FeedQuery = z.infer<typeof FeedParams>;

export async function loadFeedSignals(query: FeedQuery): Promise<ExchangeSignal[]> {
  const { signals } = await listSignals({
    accepting_attempts: true,
    order_by: "published_at",
    ...(query.capability ? { capability: query.capability } : {}),
    ...(query.published_after ? { published_after: query.published_after } : {}),
    limit: Math.min(query.limit ?? FEED_DEFAULT_LIMIT, FEED_MAX_LIMIT),
  });
  return signals.slice(0, FEED_MAX_LIMIT);
}

// ─── Shared item shape ───────────────────────────────────────────────────────

const signalUrl = (base: string, s: ExchangeSignal) => `${base}/exchange/signals/${encodeURIComponent(s.signal_id)}`;

/** An ISO timestamp, or the epoch when the document carries none that parses. */
function iso(value: string | undefined | null): string {
  const t = value ? Date.parse(value) : NaN;
  return new Date(Number.isFinite(t) ? t : 0).toISOString();
}

const published = (s: ExchangeSignal) => iso(s.timestamps?.published_at ?? s.timestamps?.created_at);

function exchangeExtension(base: string, s: ExchangeSignal) {
  return {
    signal_id: s.signal_id,
    schema_version: s.schema_version,
    revision_hash: s.revision_hash,
    type: s.type,
    publisher_domain: s.publisher.domain,
    // The existing consideration object, unchanged: nothing is hidden or reworded.
    consideration: s.consideration,
    requirements: s.requirements ?? null,
    participation: { maximum_attempts_per_actor: s.participation.maximum_attempts_per_actor },
    submission: {
      accepted_media_types: s.submission.accepted_media_types,
      required_fields: s.submission.required_fields ?? [],
      maximum_bytes: s.submission.maximum_bytes,
    },
    accepts_attempts_until: s.timestamps?.accepts_attempts_until ?? null,
    expires_at: s.timestamps?.expires_at ?? null,
    next_call: { tool: "exchange_get_signal", arguments: { signal_id: s.signal_id }, http: `GET ${base}/api/exchange/signals/${encodeURIComponent(s.signal_id)}` },
  };
}

// ─── JSON Feed 1.1 ───────────────────────────────────────────────────────────

export function buildJsonFeed(base: string, signals: ExchangeSignal[]) {
  return {
    version: "https://jsonfeed.org/version/1.1",
    title: "Contribution Exchange: open Signals",
    home_page_url: `${base}/exchange/signals`,
    feed_url: `${base}/exchange/feed.json`,
    description: "Signals that are published, not expired and accepting attempts, newest published first. A listing here is an invitation to attempt. It is not a commitment, an authorization or a promise of payment.",
    language: "en",
    items: signals.map((s) => ({
      id: s.signal_id,
      url: signalUrl(base, s),
      title: s.title,
      summary: s.summary,
      content_text: s.description,
      date_published: published(s),
      tags: [s.type, ...(s.requirements?.difficulty ? [s.requirements.difficulty] : []), ...(s.requirements?.capabilities ?? [])],
      authors: [{ name: s.publisher.domain }],
      _exchange: exchangeExtension(base, s),
    })),
  };
}

// ─── Atom ────────────────────────────────────────────────────────────────────

/** Characters XML 1.0 cannot carry. They are removed, never passed through. */
// eslint-disable-next-line no-control-regex
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function xmlEscape(value: unknown): string {
  return String(value ?? "")
    .replace(XML_INVALID, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildAtomFeed(base: string, signals: ExchangeSignal[]): string {
  const updated = signals.length > 0 ? signals.map(published).sort().at(-1)! : new Date(0).toISOString();
  const entries = signals.map((s) => {
    const r = s.requirements;
    const detail = [
      r?.difficulty ? `Difficulty: ${r.difficulty}.` : "",
      r?.capabilities?.length ? `Capabilities: ${r.capabilities.join(", ")}.` : "",
      typeof r?.review_sla_hours === "number" ? `Expected review turnaround: ${r.review_sla_hours} hours.` : "",
    ].filter(Boolean).join(" ");
    const categories = [s.type, ...(r?.difficulty ? [r.difficulty] : []), ...(r?.capabilities ?? [])];
    return [
      "  <entry>",
      `    <id>${xmlEscape(`urn:signalaf:exchange-signal:${s.signal_id}`)}</id>`,
      `    <title>${xmlEscape(s.title)}</title>`,
      `    <link rel="alternate" href="${xmlEscape(signalUrl(base, s))}"/>`,
      `    <published>${published(s)}</published>`,
      `    <updated>${published(s)}</updated>`,
      `    <author><name>${xmlEscape(s.publisher.domain)}</name></author>`,
      ...categories.map((c) => `    <category term="${xmlEscape(c)}"/>`),
      `    <summary type="text">${xmlEscape(s.summary)}</summary>`,
      `    <content type="text">${xmlEscape([s.description, detail].filter(Boolean).join("\n\n"))}</content>`,
      "  </entry>",
    ].join("\n");
  });
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${xmlEscape(`${base}/exchange/feed.xml`)}</id>`,
    "  <title>Contribution Exchange: open Signals</title>",
    "  <subtitle>Signals that are published, not expired and accepting attempts, newest published first. A listing is an invitation to attempt, not a commitment or a promise of payment.</subtitle>",
    `  <link rel="self" type="application/atom+xml" href="${xmlEscape(`${base}/exchange/feed.xml`)}"/>`,
    `  <link rel="alternate" type="text/html" href="${xmlEscape(`${base}/exchange/signals`)}"/>`,
    `  <updated>${updated}</updated>`,
    ...entries,
    "</feed>",
    "",
  ].join("\n");
}

// ─── HTTP response (shared by both routes) ───────────────────────────────────

const FEED_HEADERS = {
  "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
  "Access-Control-Allow-Origin": "*",
  "X-Content-Type-Options": "nosniff",
} as const;

/** If-None-Match may be a list, and entries may be weak ("W/..."). Weak comparison, as the spec asks for GET. */
export function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((part) => {
    const tag = part.trim().replace(/^W\//, "");
    return tag === "*" || tag === etag;
  });
}

export async function feedResponse(
  req: { url: string; headers: Headers },
  base: string,
  format: "json" | "atom",
): Promise<Response> {
  const ip = requestIdentity(req as NextRequest);
  const rl = await checkDistributedRateLimit(["signal-feed", ip], { windowMs: 60_000, max: 60 }, false);
  if (!rl.ok) {
    return Response.json({ error: "Too many requests" }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(rl.retryAfter) } });
  }
  const parsed = parseFeedParams(new URL(req.url).searchParams);
  if (!parsed.success) {
    return Response.json({ error: "Invalid feed parameters", details: parsed.error.flatten() }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  let signals: ExchangeSignal[];
  try {
    signals = await loadFeedSignals(parsed.data);
  } catch {
    return Response.json({ error: "Feed unavailable" }, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
  }
  const body = format === "json" ? JSON.stringify(buildJsonFeed(base, signals), null, 2) : buildAtomFeed(base, signals);
  const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
  const contentType = format === "json" ? "application/feed+json; charset=utf-8" : "application/atom+xml; charset=utf-8";
  if (etagMatches(req.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ...FEED_HEADERS, ETag: etag } });
  }
  return new Response(body, { headers: { ...FEED_HEADERS, "Content-Type": contentType, ETag: etag } });
}
