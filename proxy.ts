import { type NextFetchEvent, type NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { detectBot } from "@/lib/infra/bot-detect";
import { crawlerHit } from "@/lib/infra/ai-crawler";
import { captureServer } from "@/lib/infra/posthog/server";
import { anonymousAnalystRoute, anonymousAnalystChallenge } from "@/lib/mcp/plugin/anonymous-origin";

import { handleAgentFront } from "./agent-front";
import { HOME_MARKDOWN } from "@/lib/seo/home-markdown";
import { developerGuideMarkdown } from "@/lib/seo/developer-guide";
import { pricingMarkdown } from "@/lib/seo/pricing-data";
import { compareMarkdown } from "@/lib/seo/compare-data";
import { aboutMarkdown } from "@/lib/seo/about-data";
import { faqMarkdown } from "@/lib/seo/faq-data";
import { robotsWithSchemaMap } from "@/app/robots";
import { SITE_ORIGIN } from "@/lib/seo";

const HOMEPAGE_DISCOVERY_LINKS = '</.well-known/ard.json>; rel="ard", </.well-known/api-catalog>; rel="api-catalog", </index.md>; rel="alternate"; type="text/markdown", </llms.txt>; rel="alternate"; type="text/plain"';

type Representation = "text/html" | "text/markdown";

type AcceptEntry = {
  type: string;
  q: number;
  specificity: number;
  position: number;
};

function parseAccept(header: string): AcceptEntry[] {
  return header
    .split(",")
    .map((raw, position) => {
      const parts = raw.trim().split(";").map((part) => part.trim());
      const type = (parts[0] || "").toLowerCase();
      let q = 1;
      for (const part of parts.slice(1)) {
        const match = /^q=([0-9.]+)$/i.exec(part);
        if (match) {
          const parsed = Number(match[1]);
          q = Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 0;
        }
      }
      const specificity = type === "*/*" ? 0 : type.endsWith("/*") ? 1 : 2;
      return { type, q, specificity, position };
    })
    .filter((entry) => entry.type.includes("/"));
}

function matches(pattern: string, candidate: Representation): boolean {
  if (pattern === "*/*" || pattern === candidate) return true;
  const [patternMajor, patternMinor] = pattern.split("/");
  const [candidateMajor] = candidate.split("/");
  return patternMajor === candidateMajor && patternMinor === "*";
}

function preferredRepresentation(header: string | null): Representation | null {
  if (!header || header.trim() === "" || header.trim() === "*/*") return "text/html";
  const entries = parseAccept(header);
  const candidates: Representation[] = ["text/html", "text/markdown"];
  let best: Representation | null = null;
  let bestQ = -1;
  let bestPosition = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    let matched: AcceptEntry | null = null;
    for (const entry of entries) {
      if (!matches(entry.type, candidate)) continue;
      if (
        matched === null ||
        entry.specificity > matched.specificity ||
        (entry.specificity === matched.specificity && entry.position < matched.position)
      ) {
        matched = entry;
      }
    }
    if (!matched || matched.q <= 0) continue;
    if (matched.q > bestQ || (matched.q === bestQ && matched.position < bestPosition)) {
      best = candidate;
      bestQ = matched.q;
      bestPosition = matched.position;
    }
  }

  return best;
}

// AI agents that fetch a page on behalf of a person. When one of these accepts
// any format (no Accept header, or "*/*"), it gets the Markdown representation
// of pages that have one. An agent that asks for HTML still gets HTML, and
// browsers and search crawlers are never matched here.
const USER_FETCH_AGENT = /(?:^|[\s/;(])(?:ChatGPT-User|Claude-User|Perplexity-User)(?:[\s/;)]|$)/i;

function agentAcceptsAnyFormat(request: NextRequest): boolean {
  const ua = request.headers.get("user-agent") || "";
  if (!USER_FETCH_AGENT.test(ua)) return false;
  const accept = (request.headers.get("accept") || "").trim();
  return accept === "" || accept === "*/*";
}

/** Pages that carry a Markdown twin: the twin's URL and body. */
const MARKDOWN_TWINS: Record<string, { href: string; body: () => string }> = {
  "/developers": { href: "/developers.md", body: developerGuideMarkdown },
  "/pricing": { href: "/pricing.md", body: pricingMarkdown },
  "/compare": { href: "/compare.md", body: compareMarkdown },
  "/about": { href: "/about.md", body: aboutMarkdown },
  "/faq": { href: "/faq.md", body: faqMarkdown },
};

const TWIN_VARY = "Accept, Accept-Encoding, User-Agent";

function negotiatedHomepage(request: NextRequest): Response | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const pathname = request.nextUrl.pathname.length > 1
    ? request.nextUrl.pathname.replace(/\/+$/, "")
    : request.nextUrl.pathname;

  if (pathname !== "/") {
    const twin = MARKDOWN_TWINS[pathname];
    if (!twin) return null;
    // An explicit markdown preference is honored for any client; the
    // user-agent shortcut covers agents that accept any format.
    const wantsMarkdown =
      preferredRepresentation(request.headers.get("accept")) === "text/markdown" ||
      agentAcceptsAnyFormat(request);
    if (!wantsMarkdown) return null;
    return new Response(request.method === "HEAD" ? null : twin.body(), {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Cache-Control": "private, no-store",
        Vary: TWIN_VARY,
        Link: `<${twin.href}>; rel="alternate"; type="text/markdown"`,
      },
    });
  }

  const accept = request.headers.get("accept");
  const preferred = agentAcceptsAnyFormat(request) ? "text/markdown" : preferredRepresentation(accept);
  const vary = TWIN_VARY;

  if (preferred === "text/markdown") {
    return new Response(request.method === "HEAD" ? null : HOME_MARKDOWN, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        // Don't CDN-cache the markdown variant — it's rare (AI agent fetches)
        // and caching it with Vary: Accept fragments the HTML cache.
        "Cache-Control": "private, no-store",
        Vary: vary,
        Link: HOMEPAGE_DISCOVERY_LINKS,
      },
    });
  }

  if (preferred === null && accept) {
    return new Response("Not Acceptable\n\nAvailable: text/html, text/markdown\n", {
      status: 406,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        Vary: vary,
      },
    });
  }

  return null;
}

/**
 * Root middleware — AI bot logging, homepage representation negotiation, and
 * scoped auth session refresh for authenticated surfaces.
 */
export async function proxy(request: NextRequest, event?: NextFetchEvent) {
  const analystRoute = anonymousAnalystRoute(request.nextUrl.hostname, request.nextUrl.pathname);
  if (analystRoute === "public") {
    if (request.nextUrl.pathname === "/.well-known/openai-apps-challenge") {
      return anonymousAnalystChallenge(request.method);
    }
    return NextResponse.next({ request });
  }
  if (analystRoute === "blocked") {
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  // Ora connection is monitor-only; never bypass the analyst origin guard
  // or let third-party reporting change application routing.
  if (event && request.nextUrl.hostname === "signalaf.com") {
    try {
      const ora = await handleAgentFront(request, event);
      if (ora && request.nextUrl.pathname === "/__ora/status") return ora;
    } catch {
      // Observability must fail open.
    }
  }
  // ─── /api/search — proxy to analytics worker (AI Search binding) ──────
  // The worker picks its index from X-Original-Host: signalaf.com → signalaf-search.
  if (request.nextUrl.pathname === "/api/search") {
    const proxyUrl = new URL("https://moses-analytics.sigrank.workers.dev/api/search");
    request.nextUrl.searchParams.forEach((v, k) => proxyUrl.searchParams.set(k, v));
    const searchReq = new Request(proxyUrl.toString(), {
      method: request.method,
      headers: { "Content-Type": "application/json", "X-Original-Host": "signalaf.com" },
      body: request.method === "POST" ? await request.text() : undefined,
    });
    const searchResp = await fetch(searchReq);
    return new Response(searchResp.body, {
      status: searchResp.status,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-cache",
      },
    });
  }

  const bot = detectBot(request.headers.get("user-agent"));
  const hit = crawlerHit(bot, request.nextUrl, request.method);
  if (hit) {
    // Send after the response so analytics never delays or breaks the page.
    // captureServer never throws.
    const sent = captureServer(hit.distinctId, hit.event, hit.properties);
    if (event) event.waitUntil(sent);
    else void sent;
  }

  if (request.nextUrl.pathname === "/robots.txt" && (request.method === "GET" || request.method === "HEAD")) {
    return new Response(request.method === "HEAD" ? null : robotsWithSchemaMap(`${SITE_ORIGIN}/schemamap.xml`), {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
    });
  }

  const negotiated = negotiatedHomepage(request);
  if (negotiated) return negotiated;

  // Next config handles the Markdown 404 after real routes have resolved.

  const path = request.nextUrl.pathname;
  const isHomepage = path === "/";
  const isApiPath = path.startsWith("/api/v1/");
  const isAuthRoute = path.startsWith("/me/") || path === "/me" ||
    path.startsWith("/settings/") || path === "/settings";

  if (!isAuthRoute) {
    const response = NextResponse.next({ request });
    // Bot-gated Vary: Accept — gives AI agents the Vary header for
    // acceptmarkdown.com compliance without fragmenting the CDN cache
    // for browser visitors (who send varied Accept strings).
    // Next.js 15.5 may strip this on the final HTML response; the
    // markdown response already carries Vary and is private/no-store,
    // so cache collision is impossible regardless.
    // Content on these paths depends on Accept and User-Agent. Gated to AI bots
    // so browser visitors keep an unfragmented CDN cache.
    if (bot.isBot && (isHomepage || path in MARKDOWN_TWINS)) {
      response.headers.set("Vary", TWIN_VARY);
    }
    if (path in MARKDOWN_TWINS) {
      response.headers.append("Link", `<${MARKDOWN_TWINS[path].href}>; rel="alternate"; type="text/markdown"`);
    }
    if (isHomepage) {
      response.headers.append("Link", HOMEPAGE_DISCOVERY_LINKS);
    }
    // Deprecation policy discovery — point agents at the versioning
    // and deprecation policy on every /api/v1/ response.
    if (isApiPath) {
      response.headers.set(
        "Link",
        '</developers#versioning>; rel="deprecation-policy"',
      );
    }
    return response;
  }

  let response = NextResponse.next({ request });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return response;

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet)
          request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  await supabase.auth.getUser();
  return response;
}

export const config = {
  matcher: [
    { source: "/:path*", has: [{ type: "host", value: "analyst.signalaf.com" }] },
    // The crawler files, so we can see which AI crawlers read them. Other
    // .txt and .xml files stay excluded and are served without the proxy.
    "/__ora/status",
    "/robots.txt",
    "/llms.txt",
    "/llms-full.txt",
    "/agents.md",
    "/openapi.json",
    "/.well-known/:path*",
    "/ask/:path*",
    "/mcp/:path*",
    "/sitemap.xml",
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|css|js|map|woff|woff2|ttf|eot|otf)).*)",
  ],
};
