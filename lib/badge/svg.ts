/**
 * lib/badge/svg.ts — pure shields-style README badge renderer.
 *
 * No framework imports so node --test can load it directly. The route
 * (app/badge/[codename]/route.ts) does the single-operator read and calls
 * these helpers. The Yield label comes from canon (TOKEN_METRICS Y.01) and is
 * passed in by the route (canon-ids uses path aliases node --test cannot load).
 * No grades and no percentiles.
 */
export const BADGE_METRICS = ["rank", "yield", "class"] as const;
export type BadgeMetric = (typeof BADGE_METRICS)[number];

export const BADGE_CACHE_CONTROL =
  "public, s-maxage=3600, stale-while-revalidate=86400";

/** Allowlist: anything other than rank / yield / class falls back to rank. */
export function parseBadgeMetric(raw: string | null | undefined): BadgeMetric {
  return (BADGE_METRICS as readonly string[]).includes(raw ?? "")
    ? (raw as BadgeMetric)
    : "rank";
}

/** Strip a trailing .svg from the route segment (case-insensitive). */
export function stripSvgSuffix(segment: string): string {
  return segment.replace(/\.svg$/i, "");
}

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function compactYield(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)}B`
    : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M`
    : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K`
    : n.toFixed(0);
}

export interface BadgeInput {
  classTier: string;
  /** Field rank; 0/null when unresolved or pending. */
  rank: number | null;
  yieldValue: number | null;
  nonCompounding?: boolean;
  pending?: boolean;
}

/** Label + value text for the requested metric. */
export function badgeText(
  op: BadgeInput | null,
  metric: BadgeMetric,
  yieldName: string,
): { label: string; value: string } {
  if (!op) return { label: "SigRank", value: "not ranked" };
  const hasYield =
    !op.pending && !op.nonCompounding && op.yieldValue != null;
  const yieldText = hasYield ? compactYield(op.yieldValue as number) : "n/a";
  if (metric === "yield") return { label: yieldName, value: yieldText };
  if (metric === "class") return { label: "SigRank class", value: op.classTier };
  const rank = !op.pending && op.rank && op.rank > 0 ? `#${op.rank}` : null;
  return {
    label: "SigRank",
    value: rank
      ? `${rank} · ${op.classTier} · ${yieldName} ${yieldText}`
      : `${op.classTier} · ${yieldName} ${yieldText}`,
  };
}

export function renderBadgeSvg(label: string, value: string): string {
  const l = escapeXml(label);
  const v = escapeXml(value);
  const lw = Math.round(label.length * 6.6 + 16);
  const vw = Math.round(value.length * 6.6 + 16);
  const w = lw + vw;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${l}: ${v}"><title>${l}: ${v}</title><clipPath id="r"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath><g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#18181b"/><rect x="${lw}" width="${vw}" height="20" fill="#0f766e"/></g><g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11"><text x="${lw / 2}" y="14">${l}</text><text x="${lw + vw / 2}" y="14">${v}</text></g></svg>`;
}

/** SVG response; always HTTP 200 so a README never shows a broken image. */
export function badgeResponse(svg: string): Response {
  return new Response(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": BADGE_CACHE_CONTROL,
      // Belt and braces: the badge is an image, never a search result.
      "X-Robots-Tag": "noindex",
    },
  });
}
