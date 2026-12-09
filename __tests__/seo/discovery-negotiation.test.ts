// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/infra/posthog/server", () => ({
  captureServer: vi.fn(async () => {}),
}));

import { proxy } from "@/proxy";
import { GET as indexMarkdown } from "@/app/index.md/route";

function request(path: string, accept: string, method = "GET") {
  return new NextRequest(`https://signalaf.com${path}`, {
    method,
    headers: { accept, "user-agent": "Claude-User" },
  });
}

describe("homepage discovery across representations", () => {
  it("advertises the same discovery links in HTML and Markdown", async () => {
    const html = await proxy(request("/", "text/html"));
    const markdown = await proxy(request("/", "text/markdown"));
    expect(markdown.headers.get("link")).toBe(html.headers.get("link"));
    for (const target of ["/.well-known/ard.json", "/.well-known/api-catalog", "/index.md", "/llms.txt"]) {
      expect(markdown.headers.get("link")).toContain(`<${target}>`);
    }
    expect(markdown.headers.get("content-type")).toContain("text/markdown");
    expect(markdown.headers.get("vary")).toContain("Accept");
    expect(markdown.headers.get("cache-control")).toBe("private, no-store");
    expect(await markdown.text()).toBe(await indexMarkdown().text());
  });

  it("keeps discovery headers on HEAD without returning Markdown content", async () => {
    const head = await proxy(request("/", "text/markdown", "HEAD"));
    expect(head.status).toBe(200);
    expect(head.headers.get("link")).toContain('rel="ard"');
    expect(await head.text()).toBe("");
  });

  it("respects explicit representation preferences and exclusions", async () => {
    const html = await proxy(request("/", "text/html;q=1,text/markdown;q=0.5"));
    expect(html.headers.get("x-middleware-next")).toBe("1");
    const unavailable = await proxy(request("/", "text/html;q=0,text/markdown;q=0"));
    expect(unavailable.status).toBe(406);
  });

  it("lets pages without a Markdown twin resolve normally when a crawler prefers Markdown", async () => {
    const page = await proxy(request("/methodology", "text/markdown"));
    expect(page.headers.get("x-middleware-next")).toBe("1");
  });
});

describe("Schema Feeds discovery", () => {
  it("preserves crawler policy and advertises an absolute Schema Map URL", async () => {
    const response = await proxy(request("/robots.txt", "text/plain"));
    const body = await response.text();
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(body).toContain("User-Agent: OAI-SearchBot");
    expect(body).toContain("Disallow: /api/");
    expect(body).toContain("Allow: /api/exchange/signals");
    expect(body).toContain("Sitemap: https://signalaf.com/sitemap.xml");
    expect(body).toContain("schemamap: https://signalaf.com/schemamap.xml");
    expect(await (await proxy(request("/robots.txt", "text/plain", "HEAD"))).text()).toBe("");
  });

  it("points the Schema Map at the JSON Lines feed", async () => {
    const { GET } = await import("@/app/schemamap.xml/route");
    const response = GET();
    expect(response.headers.get("content-type")).toContain("application/xml");
    const body = await response.text();
    expect(body).toContain("<loc>https://signalaf.com/docs/feed.jsonl</loc>");
    expect(body).toContain("<sf:contentType>structuredData/schema.org</sf:contentType>");
  });
});
