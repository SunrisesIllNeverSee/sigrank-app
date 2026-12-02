/**
 * GET /exchange/skill.zip — the portable skill as a zip, built from the same
 * text as /exchange/skill/SKILL.md. Deterministic: the same text gives the same bytes.
 */

import { SITE_ORIGIN } from "@/lib/seo";
import { buildSkillZip, SKILL_NAME } from "@/lib/exchange/skill-package";

export const revalidate = 3600;

export async function GET() {
  const zip = buildSkillZip(SITE_ORIGIN ?? "https://signalaf.com");
  return new Response(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${SKILL_NAME}.zip"`,
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
