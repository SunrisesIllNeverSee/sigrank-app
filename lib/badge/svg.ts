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

export const BADGE_ERROR_CACHE_CONTROL =
  "public, s-maxage=60, stale-if-error=3600";
export const MAX_CODENAME_LENGTH = 64;

/** True when the codename is empty, too long, or has control characters. */
export function isUnqueryableCodename(codename: string): boolean {
  // eslint-disable-next-line no-control-regex
  return !codename || codename.length > MAX_CODENAME_LENGTH || /[\u0000-\u001F\u007F]/.test(codename);
}

/** Percent-encode a codename for a Markdown link target (parens included). */
export function markdownEncodeCodename(codename: string): string {
  return encodeURIComponent(codename).replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/** Strip a trailing .svg from the route segment (case-insensitive). */
export function stripSvgSuffix(segment: string): string {
  return segment.replace(/\.svg$/i, "");
}

/** XML 1.0 illegal characters: U+0000-0008, 000B, 000C, 000E-001F, FFFE, FFFF. */
// eslint-disable-next-line no-control-regex
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

export function escapeXml(s: string): string {
  return s
    .replace(XML_ILLEGAL, "")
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
export function badgeResponse(
  svg: string,
  cacheControl: string = BADGE_CACHE_CONTROL,
): Response {
  return new Response(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cross-Origin-Resource-Policy": "cross-origin",
      // Belt and braces: the badge is an image, never a search result.
      "X-Robots-Tag": "noindex",
    },
  });
}
