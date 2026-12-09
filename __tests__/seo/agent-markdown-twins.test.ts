// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import matter from "gray-matter";

vi.mock("@/lib/infra/posthog/server", () => ({ captureServer: vi.fn(async () => {}) }));
vi.mock("@/lib/board", () => ({ getLeaderboard: () => { throw new Error("Markdown twins must not read live data"); } }));

import { proxy } from "@/proxy";
import { SITE_ORIGIN } from "@/lib/seo";
import { GET as compareMd } from "@/app/compare.md/route";
import { GET as aboutMd } from "@/app/about.md/route";
import { GET as faqMd } from "@/app/faq.md/route";
import { COMPARE_FAQS } from "@/lib/seo/compare-data";
import { ABOUT_CORE_FAQS } from "@/lib/seo/about-data";
import { ALL_FAQS } from "@/lib/seo/faq-data";
import { ABOUT_MORE_FAQS } from "@/lib/seo/page-faqs";

const twins = [
  { path: "/compare", route: compareMd },
  { path: "/about", route: aboutMd },
  { path: "/faq", route: faqMd },
];

function request(path: string, accept: string, userAgent = "Mozilla/5.0 (Macintosh) Chrome/130") {
  return new NextRequest(`${SITE_ORIGIN}${path}`, { headers: { accept, "user-agent": userAgent } });
}

describe("Markdown twins for /compare, /about and /faq", () => {
  for (const { path, route } of twins) {
    it(`${path}.md serves text/markdown with canonical front matter`, async () => {
      const response = route();
      expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
      expect(response.headers.get("link")).toBe(`<${path}>; rel="canonical"`);
      const { data, content } = matter(await response.text());
      expect(data.title).toBeTruthy();
      expect(data.description).toBeTruthy();
      expect(data.canonical).toBe(`${SITE_ORIGIN}${path}`);
      expect(content.trim().startsWith("# ")).toBe(true);
    });

    it(`${path} negotiates Markdown for agents and explicit Accept, HTML for browsers`, async () => {
      const agent = await proxy(request(path, "*/*", "Claude-User"));
      expect(agent.headers.get("content-type")).toContain("text/markdown");
      expect(agent.headers.get("vary")).toContain("Accept");
      expect(agent.headers.get("link")).toContain(`<${path}.md>; rel="alternate"; type="text/markdown"`);
      expect(await agent.text()).toBe(await route().text());

      const explicit = await proxy(request(path, "text/markdown"));
      expect(explicit.headers.get("content-type")).toContain("text/markdown");

      const chrome = await proxy(request(path, "text/html,application/xhtml+xml,*/*;q=0.8"));
      expect(chrome.headers.get("x-middleware-next")).toBe("1");
      expect(chrome.headers.get("content-type") ?? "").not.toContain("text/markdown");
      expect(chrome.headers.get("link")).toContain(`<${path}.md>; rel="alternate"; type="text/markdown"`);
    });
  }

  it("/faq.md carries every real question and answer the page lists", async () => {
    const markdown = await faqMd().text();
    expect(ALL_FAQS.length).toBeGreaterThan(10);
    for (const faq of ALL_FAQS) {
      expect(markdown).toContain(`### ${faq.question}`);
      expect(markdown).toContain(faq.answer);
    }
  });

  it("/compare.md describes the tool, its API/MCP route and carries the page FAQs", async () => {
    const markdown = await compareMd().text();
    expect(markdown).toContain("compare_to_field");
    expect(markdown).toContain(`${SITE_ORIGIN}/api/mcp`);
    for (const faq of COMPARE_FAQS) expect(markdown).toContain(faq.answer);
  });

  it("/about.md matches the page copy and FAQs", async () => {
    const markdown = await aboutMd().text();
    for (const faq of [...ABOUT_CORE_FAQS, ...ABOUT_MORE_FAQS]) expect(markdown).toContain(faq.answer);
    expect(markdown).toContain("Volume alone is noise. Yield is signal.");
  });
});
