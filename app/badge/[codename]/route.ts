/**
 * app/badge/[codename]/route.ts — README badge, served at /badge/<codename>.svg
 *
 * Next's App Router captures the whole segment ("name.svg") as [codename];
 * the .svg suffix is stripped here. Single-operator read only (getOperator);
 * never getLeaderboard (Supabase egress is capped). getOperator returns null
 * for retired operators, so they get the neutral badge too.
 *
 * Query: ?metric=rank|yield|class (allowlist; anything else = rank).
 * Not in the sitemap or llms (profiles are search-off); X-Robots-Tag noindex.
 */
import { getOperator } from "@/lib/board";
import { TOKEN_METRICS } from "@/lib/identity/canon-ids";
import {
  BADGE_ERROR_CACHE_CONTROL,
  badgeResponse,
  isUnqueryableCodename,
  badgeText,
  parseBadgeMetric,
  renderBadgeSvg,
  stripSvgSuffix,
  type BadgeInput,
} from "@/lib/badge/svg";

export const runtime = "nodejs";

const YIELD_NAME = TOKEN_METRICS["Y.01"].name;

export async function GET(
  req: Request,
  { params }: { params: Promise<{ codename: string }> },
): Promise<Response> {
  const metric = parseBadgeMetric(new URL(req.url).searchParams.get("metric"));
  // Route handlers receive [codename] already decoded (see lib/route-params.ts),
  // so no extra decode here: a second decode would corrupt names with "%".
  const { codename: raw } = await params;
  const codename = stripSvgSuffix(raw);
  const neutral = (cc?: string) =>
    badgeResponse(
      renderBadgeSvg(...(((t) => [t.label, t.value] as const)(badgeText(null, metric, YIELD_NAME)))),
      cc,
    );

  // Bounds before any DB call. Never log the raw codename.
  if (isUnqueryableCodename(codename)) return neutral();

  let row: Awaited<ReturnType<typeof getOperator>>;
  try {
    try {
      row = await getOperator(codename, true);
    } catch (err) {
      // strictLive throws when Supabase is unconfigured. Keep local dev on the
      // mock fallback; in production a throw is an outage.
      if (process.env.NODE_ENV === "production") throw err;
      row = await getOperator(codename);
    }
  } catch {
    return neutral(BADGE_ERROR_CACHE_CONTROL);
  }

  const input: BadgeInput | null = row
    ? {
        classTier: row.snapshot.class_tier,
        rank: row.global_rank,
        yieldValue: row.snapshot.cascade?.yield_ ?? null,
        nonCompounding: !!row.snapshot.cascade?.nonCompounding,
        pending: !!row.pending,
      }
    : null;
  const { label, value } = badgeText(input, metric, YIELD_NAME);
  return badgeResponse(renderBadgeSvg(label, value));
}
