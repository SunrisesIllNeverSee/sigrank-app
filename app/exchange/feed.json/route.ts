/**
 * GET /exchange/feed.json — the opportunity feed (JSON Feed 1.1). Public, read-only, cached.
 * Lists Signals that are accepting attempts, newest first. Filters: capability,
 * published_after, limit (at most 50).
 */

import { NextRequest } from "next/server";
import { SITE_ORIGIN } from "@/lib/seo";
import { feedResponse } from "@/lib/exchange/signal-feed";

export async function GET(req: NextRequest) {
  return feedResponse(req, SITE_ORIGIN ?? "https://signalaf.com", "json");
}
