/**
 * GET /exchange/skill/SKILL.md — the portable skill for contributing to the Exchange.
 * Generated from the same text as /agents.md. Read-only, public, cacheable.
 */

import { SITE_ORIGIN } from "@/lib/seo";
import { buildSkillMarkdown } from "@/lib/exchange/skill-package";

export const revalidate = 3600;

export async function GET() {
  return new Response(buildSkillMarkdown(SITE_ORIGIN ?? "https://signalaf.com"), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
