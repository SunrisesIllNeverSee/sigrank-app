/**
 * app/api/v1/stats/route.ts — Aggregate stats endpoint.
 *
 * Returns quantified statistics for AI engines (AEO Item 2a).
 * AI search engines cite numbers — this endpoint provides the canonical
 * aggregate stats that llms.txt, JSON-LD, and the homepage all reference.
 *
 * GET /api/v1/stats → { total_operators, total_tokens, median_yield, ... }
 *
 * Yield aggregates, token sums, platform and class counts come from the board's
 * own read (lib/stats/board-stats.ts): every operator with an all-time record,
 * one row each. median_yield is the tracked median shown on /sigrank. The other
 * fields come from the system_stats singleton.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getHomepageStats } from "@/lib/board";
import { rateLimit, rateLimitHeaders, rateLimitedResponse } from "@/lib/infra/api-gate";
import { getBoardStats } from "@/lib/stats/board-stats";

export const revalidate = 3600;

export async function GET(req: NextRequest) {
  const rl = rateLimit(req);
  if (!rl.ok) return rateLimitedResponse(rl);

  const homeStats = await getHomepageStats();

  // Default response from homepage stats (system_stats singleton)
  const stats: Record<string, unknown> = {
    total_operators: homeStats.total_operators,
    total_snapshots: homeStats.total_snapshots,
    total_tokens_scored: homeStats.total_tokens_scored,
    transmitter_count: homeStats.transmitter_count,
    top_operator: homeStats.top_operator_codename,
    top_yield: homeStats.top_yield,
    median_yield: 0,
    active_last_hour: homeStats.active_last_hour,
    comparisons_ran: homeStats.comparisons_ran,
    is_placeholder: homeStats.isPlaceholder,
  };

  // Board aggregates. Left out while the board has no rows to read.
  if (!homeStats.isPlaceholder) {
    const board = await getBoardStats();
    if (board) Object.assign(stats, board, { median_yield: board.median_yield ?? 0 });
  }

  // Add known constants
  stats.models_tracked = 3304;
  stats.zenodo_doi = "10.5281/zenodo.21900519";
  stats.install = "npx sigrank";
  stats.privacy = "Token counts only. Never prompts.";

  return NextResponse.json(stats, {
    headers: {
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      "Access-Control-Allow-Origin": "*",
      ...rateLimitHeaders(rl),
    },
  });
}
