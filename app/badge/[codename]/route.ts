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
import { decodeCodename } from "@/lib/route-params";
import {
  badgeResponse,
  badgeText,
  parseBadgeMetric,
  renderBadgeSvg,
  stripSvgSuffix,
  type BadgeInput,
} from "@/lib/badge/svg";

export const runtime = "nodejs";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ codename: string }> },
): Promise<Response> {
  const metric = parseBadgeMetric(new URL(req.url).searchParams.get("metric"));
  const { codename: raw } = await params;
  const codename = stripSvgSuffix(decodeCodename(raw));

  let input: BadgeInput | null = null;
  try {
    const row = codename ? await getOperator(codename) : null;
    if (row) {
      input = {
        classTier: row.snapshot.class_tier,
        rank: row.global_rank,
        yieldValue: row.snapshot.cascade?.yield_ ?? null,
        nonCompounding: !!row.snapshot.cascade?.nonCompounding,
        pending: !!row.pending,
      };
    }
  } catch {
    input = null;
  }
  const { label, value } = badgeText(input, metric, TOKEN_METRICS["Y.01"].name);
  return badgeResponse(renderBadgeSvg(label, value));
}
