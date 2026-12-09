// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import matter from "gray-matter";

vi.mock("@/lib/infra/posthog/server", () => ({
  captureServer: vi.fn(async () => {}),
}));

import { proxy } from "@/proxy";
import { organization } from "@/lib/jsonld";
import { GET as pricingMd } from "@/app/pricing.md/route";
import { GET as sandboxReference } from "@/app/api/sandbox/reference/route";
import SandboxPage, { metadata as sandboxMetadata } from "@/app/sandbox/page";
import { developerGuideMarkdown } from "@/lib/seo/developer-guide";
import { GET as protectedResource } from "@/app/.well-known/oauth-protected-resource/route";

function req(path: string, ua: string, accept?: string, method = "GET") {
  const headers: Record<string, string> = { "user-agent": ua };
  if (accept !== undefined) headers.accept = accept;
  return new NextRequest(`https://signalaf.com${path}`, { method, headers });
}

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

describe("user-fetch agent markdown", () => {
  for (const ua of ["ChatGPT-User/1.0", "Claude-User/1.0", "Mozilla/5.0 AppleWebKit/537.36 (compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)"]) {
    it(`serves markdown on the homepage to ${ua.slice(0, 20)} when it accepts any format`, async () => {
      for (const accept of ["*/*", undefined]) {
        const res = await proxy(req("/", ua, accept));
        expect(res.headers.get("content-type")).toContain("text/markdown");
        expect(res.headers.get("vary")).toBe("Accept, Accept-Encoding, User-Agent");
        expect((await res.text()).startsWith("---")).toBe(true);
      }
    });
  }

  it("serves the developer guide markdown to a user-fetch agent", async () => {
    const res = await proxy(req("/developers", "Claude-User/1.0", "*/*"));
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(await res.text()).toBe(developerGuideMarkdown());
  });

  it("still gives HTML to an agent that asks for HTML", async () => {
    const res = await proxy(req("/", "Claude-User/1.0", "text/html"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("leaves browsers and search crawlers on HTML", async () => {
    for (const ua of [CHROME, GOOGLEBOT, "Bingbot/2.0", "GPTBot/1.0"]) {
      for (const accept of ["*/*", "text/html,application/xhtml+xml,*/*;q=0.8"]) {
        const res = await proxy(req("/", ua, accept));
        expect(res.headers.get("x-middleware-next")).toBe("1");
      }
    }
  });

  it("serves pricing markdown and honors an explicit markdown preference for any client", async () => {
    const byAgent = await proxy(req("/pricing", "Claude-User/1.0", "*/*"));
    expect(byAgent.headers.get("content-type")).toContain("text/markdown");
    expect(byAgent.headers.get("link")).toBe('</pricing.md>; rel="alternate"; type="text/markdown"');
    for (const accept of ["text/markdown", "text/markdown, */*;q=0.8"]) {
      for (const path of ["/developers", "/pricing", "/developers/"]) {
        const res = await proxy(req(path, CHROME, accept));
        expect(res.headers.get("content-type")).toContain("text/markdown");
        expect(res.headers.get("vary")).toBe("Accept, Accept-Encoding, User-Agent");
      }
      const agent = await proxy(req("/developers", "Claude-User/1.0", accept));
      expect(agent.headers.get("content-type")).toContain("text/markdown");
    }
    const browser = await proxy(req("/pricing", CHROME, "text/html,*/*;q=0.8"));
    expect(browser.headers.get("x-middleware-next")).toBe("1");
    expect(browser.headers.get("link")).toContain("</pricing.md>");
    const botHtml = await proxy(req("/pricing", "Claude-User/1.0", "text/html"));
    expect(botHtml.headers.get("vary")).toBe("Accept, Accept-Encoding, User-Agent");
  });

  it("does not touch pages without a markdown twin", async () => {
    const res = await proxy(req("/methodology", "Claude-User/1.0", "*/*"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});

describe("entity linking and discovery surfaces", () => {
  it("lists GitHub and npm profiles in Organization sameAs", () => {
    const sameAs = organization().sameAs;
    expect(sameAs).toContain("https://github.com/SunrisesIllNeverSee");
    expect(sameAs).toContain("https://www.npmjs.com/package/sigrank");
    expect(sameAs).toContain("https://www.linkedin.com/company/mos2es");
  });

  it("serves a pricing.md with a top-level heading", async () => {
    const res = pricingMd();
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    const text = await res.text();
    expect(text).toMatch(/\n# SignalAF pricing/);
    const parsed = matter(text).data as Record<string, string>;
    expect(parsed.title).toBe("SignalAF Pricing: Free During Build Stage");
    expect(parsed.canonical).toBe("https://signalaf.com/pricing");
  });

  it("exposes a synthetic, non-persistent sandbox page and reference", async () => {
    const body = await (await sandboxReference()).json();
    expect(body.environment).toBe("synthetic");
    expect(body.persisted).toBe(false);
    expect(sandboxMetadata.alternates).toEqual({ canonical: "/sandbox" });
    expect(SandboxPage).toBeTypeOf("function");
  });

  it("keeps the protected-resource metadata honest about OAuth", async () => {
    const metadata = await (await protectedResource()).json();
    expect(metadata.authorization_servers).toBeUndefined();
  });
});
