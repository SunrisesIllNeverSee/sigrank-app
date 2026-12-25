import { withWorkflow } from "workflow/next";
import type { NextConfig } from "next";

// PostHog reverse proxy target. Defaults to US cloud; set NEXT_PUBLIC_POSTHOG_HOST
// to https://eu.i.posthog.com for an EU project (assets host derives automatically).
const POSTHOG_HOST =
  process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com";
const POSTHOG_ASSETS = POSTHOG_HOST.includes("eu.")
  ? "https://eu-assets.i.posthog.com"
  : "https://us-assets.i.posthog.com";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // CI already runs tsc + lint (hygiene job) — skip the in-build pass to
  // cut Vercel build CPU minutes on every main push.
  typescript: { ignoreBuildErrors: true },
  // Next.js 16 does not accept eslint in NextConfig; lint runs separately in CI.
  // Don't 308-redirect /ingest → /ingest/ ; PostHog ingestion paths are exact.
  skipTrailingSlashRedirect: true,
  // Include content/blog/ in serverless function file tracing so ISR
  // revalidation of /blog can read markdown files at runtime.
  outputFileTracingIncludes: {
    "/blog": ["./content/blog/**/*"],
    "/blog/[slug]": ["./content/blog/**/*"],
  },
  // Analytics reverse proxy: the browser POSTs to signalaf.com/ingest (same origin)
  // and Next forwards to PostHog cloud — survives ad-blockers, no third-party domain.
  async rewrites() {
    return {
      afterFiles: [
        { source: "/referee", destination: "/referee-app/index.html" },
        { source: "/referee/", destination: "/referee-app/index.html" },
        { source: "/ingest/static/:path*", destination: `${POSTHOG_ASSETS}/static/:path*` },
        { source: "/ingest/:path*", destination: `${POSTHOG_HOST}/:path*` },
        // Only include the dashboard proxy when its upstream is configured.
        ...(process.env.OTEL_LIVE_ORIGIN
          ? [
              { source: "/otel", destination: `${process.env.OTEL_LIVE_ORIGIN}/` },
              { source: "/otel/:path*", destination: `${process.env.OTEL_LIVE_ORIGIN}/:path*` },
            ]
          : []),
      ],
      // Only a dedicated Markdown client gets the alternate recovery page.
      // Static assets and dynamic pages have already been matched at this stage.
      fallback: [{
        source: "/:path((?!api(?:/|$)|auth(?:/|$)|internal(?:/|$)|_next(?:/|$)|\\.well-known(?:/|$)).+)",
        has: [{ type: "header" as const, key: "accept", value: "text/markdown" }],
        destination: "/404.md",
      }],
    };
  },
  async headers() {
    return [
      // NOTE (2026-08-28): the explicit Cache-Control header for /user/:codename*
      // was REMOVED. It was overriding Vercel's native ISR edge caching, which
      // prevented revalidatePath() from busting the edge CDN cache after a
      // snapshot submit. With native ISR (revalidate=21600 on the page), Vercel
      // edge-caches the page AND respects revalidatePath — so the profile
      // updates immediately after a submission. The original header was added
      // 2026-07-24 because the page was force-dynamic (no edge caching); now
      // that the page is ISR, Vercel handles edge caching natively.
      {
        // Hall of Signal is ISR (force-static + revalidate=3600). Edge-cache
        // the prerendered HTML so LCP is instant. s-maxage=3600 matches the
        // revalidate window; stale-while-revalidate keeps serving during refresh.
        // On-demand revalidation via revalidateTouchedWindows() busts on submit.
        source: "/hall",
        headers: [
          {
            key: "Cache-Control",
            value: "public, s-maxage=3600, stale-while-revalidate=7200",
          },
        ],
      },
      {
        // /compare is ISR (force-static + revalidate=3600). The default view
        // (day-seeded pick vs the-field) is prerendered and edge-cached.
        // Each unique ?a=X&b=Y combination is SSR'd on first request then cached.
        source: "/compare",
        headers: [
          {
            key: "Cache-Control",
            value: "public, s-maxage=3600, stale-while-revalidate=7200",
          },
        ],
      },
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
          },
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.vercel-scripts.com https://www.googletagmanager.com",
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data: https:",
              "media-src 'self' https://mos2es.com",
              "font-src 'self' data:",
              "connect-src 'self' https://*.posthog.com https://*.supabase.co wss://*.supabase.co https://www.google-analytics.com https://*.google-analytics.com",
              "frame-ancestors 'self'",
            ].join("; "),
          },
        ],
      },
      // The live usage dashboard stays public by link but out of search results (owner, 2026-12-25).
      // A header, not robots.txt: crawlers must be able to fetch the page to see the noindex.
      {
        source: "/otel/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      },
      ...["/referee", "/referee-app/:path*"].map((source) => ({
        // The Referee landing page embeds its promo from YouTube — allow that one frame origin
        source,
        headers: [
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.vercel-scripts.com https://www.googletagmanager.com",
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data: https:",
              "media-src 'self' https://mos2es.com",
              "font-src 'self' data:",
              "connect-src 'self' https://*.posthog.com https://*.supabase.co wss://*.supabase.co https://www.google-analytics.com https://*.google-analytics.com",
              "frame-src https://www.youtube-nocookie.com",
              "frame-ancestors 'self'",
            ].join("; "),
          },
        ],
      })),
      {
        // Dashboards use Chart.js from CDN — allow jsdelivr in script-src
        source: "/dashboards/:path*",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://*.vercel-scripts.com https://www.googletagmanager.com",
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data: https:",
              "font-src 'self' data:",
              "connect-src 'self' https://www.google-analytics.com https://*.google-analytics.com",
              "frame-ancestors 'self'",
            ].join("; "),
          },
        ],
      },
    ];
  },
  // Note (owner 2026-06-22): the /operators → /leaderboard + /user redirects were REMOVED
  // (owner wants a clean slate — old /operators[...] bookmarks now 404, by design). All
  // internal links already point at the new /leaderboard + /user/<codename> routes.
  //
  // /wiki/three-degrees → /wiki/four-degrees (owner 2026-07-17: renamed after expanding
  // from 3 to 4 columns. Keep the redirect so old bookmarks + search indexes resolve.)
  //
  // /research/q1-2026 + /research/q2-2026 → /research (owner 2026-07-19: Q1/Q2 reports
  // archived, replaced by State of the Index. 301 so old bookmarks + search indexes
  // resolve to the current page instead of a 404 dead end.)
  async redirects() {
    return [
      {
        source: "/docs",
        destination: "/developers",
        permanent: true,
      },
      {
        source: "/documentation",
        destination: "/developers",
        permanent: true,
      },
      {
        source: "/wiki/three-degrees",
        destination: "/wiki/four-degrees",
        permanent: true,
      },
      {
        source: "/research/q1-2026",
        destination: "/research",
        permanent: true,
      },
      {
        source: "/research/q2-2026",
        destination: "/research",
        permanent: true,
      },
      // External links to /blog/volume-isnt-yield sometimes append an em-dash
      // (URL-encoded as %E2%80%94), causing a 404 that PostHog recorded as a
      // 10-second LCP. Redirect to the correct slug.
      {
        source: "/blog/volume-isnt-yield%E2%80%94",
        destination: "/blog/volume-isnt-yield",
        permanent: true,
      },
      // /how-it-works is a wiki section anchor, not a standalone page. Real
      // users hit it directly (3 visitors/30d per PostHog) — redirect to the
      // wiki section instead of 404.
      {
        source: "/how-it-works",
        destination: "/wiki#how-it-works",
        permanent: true,
      },
      // /research/raw and /research/metrics were removed during the Q1/Q2
      // archive. Redirect to /research so old bookmarks resolve.
      {
        source: "/research/raw",
        destination: "/research",
        permanent: true,
      },
      {
        source: "/research/metrics",
        destination: "/research",
        permanent: true,
      },
      // /open-vs-closed is the North Star P0 route name for the open-vs-proprietary
      // boundary page. Content lives at /standard/open-vs-proprietary; redirect so
      // the P0 route resolves instead of 404.
      {
        source: "/open-vs-closed",
        destination: "/standard/open-vs-proprietary",
        permanent: true,
      },
      // The seeded leaderboard used to live at sigeconomy.com/all-time. That
      // domain is retired (owner, 2026-11-11). The historic seed archive is
      // /board/history, so old bookmarks and search indexes go there.
      {
        source: "/board/seeded",
        destination: "/board/history",
        permanent: true,
      },
      // NS-02.04 named category pages — redirect to nearest existing equivalents
      {
        source: "/ai-operator-benchmark",
        destination: "/ai-operator-scoring",
        permanent: true,
      },
      {
        source: "/token-efficiency",
        destination: "/metrics/yield-cascade",
        permanent: true,
      },
      // /privacy-preserving-ai-telemetry is now a real page (NS-02.05 privacy portal)
      {
        source: "/ai-coding-analytics",
        destination: "/ai-operator-scoring",
        permanent: true,
      },
      // 2026-11 spam-update consolidation: measured near-duplicates fold into
      // one page each (308). Unique content from the retired keyword pages was
      // carried into /ai-operator-scoring.
      {
        source: "/ai-benchmarking",
        destination: "/ai-operator-scoring",
        permanent: true,
      },
      {
        source: "/ai-coding-metrics",
        destination: "/ai-operator-scoring",
        permanent: true,
      },
      {
        source: "/operator-performance",
        destination: "/ai-operator-scoring",
        permanent: true,
      },
      {
        source: "/cascade-analysis",
        destination: "/token-cascade",
        permanent: true,
      },
      // 2026-11 metrics consolidation: 16 metrics pages → 7. Wiki metric stubs
      // and the word-era Compression page fold into /metrics or the matching
      // /metrics/* reference page.
      { source: "/metrics/compression-ratio", destination: "/metrics#compression-ratio", permanent: true },
      { source: "/wiki/metrics", destination: "/metrics", permanent: true },
      { source: "/wiki/metrics/yield", destination: "/metrics/yield-cascade", permanent: true },
      { source: "/wiki/metrics/leverage", destination: "/metrics/leverage", permanent: true },
      { source: "/wiki/metrics/velocity", destination: "/metrics/velocity", permanent: true },
      { source: "/wiki/metrics/snr", destination: "/metrics/signal-to-noise-ratio", permanent: true },
      { source: "/wiki/metrics/output-flow-share", destination: "/metrics#output-flow-share", permanent: true },
      { source: "/wiki/metrics/context-activity-ratio", destination: "/metrics#context-activity-ratio", permanent: true },
      { source: "/wiki/metrics/active-output-share", destination: "/metrics#active-output-share", permanent: true },
      { source: "/wiki/metrics/scale-v", destination: "/metrics#scale-v", permanent: true },
      // 2026-12 recovery (R-14 / TECH-07): legacy paths that 404ed although a page
      // with the same intent exists. Only clear same-intent targets are listed;
      // /operators (owner removed it on purpose), /marketplace, /sandbox,
      // /account/subscription, the retired blog post and the /wiki/{ct,tests,
      // measurement,validation,governance} section paths stay 404 (no matching
      // replacement page). See __tests__/seo/legacy-redirects.test.mjs.
      { source: "/ai-operator", destination: "/ai-operator-scoring", permanent: true },
      { source: "/ai-user-leaderboard", destination: "/board/all", permanent: true },
      { source: "/board", destination: "/board/all", permanent: true },
      { source: "/vercel/import", destination: "/vercel", permanent: true },
      // Not redirected on purpose (review 2026-12-01): /dashboards/index.html, /dashboards/ and
      // /tools/yield-calculator/ all return 200 in production and carry a self canonical to
      // the slashless URL. /dashboards is served by the static public/dashboards/index.html
      // directory index (no rewrite), so a redirect from /dashboards/index.html could interact
      // with that serving, and skipTrailingSlashRedirect makes a "/x/" -> "/x" source loop-prone.
      // The canonical does the folding.
    ];
  },
};

export default withWorkflow(nextConfig);

import('@opennextjs/cloudflare').then(m => m.initOpenNextCloudflareForDev());
