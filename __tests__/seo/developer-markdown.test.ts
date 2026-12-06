// @vitest-environment node
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import DevelopersPage, { metadata } from "@/app/developers/page";
import { GET } from "@/app/developers.md/route";
import { DEVELOPER_GUIDE } from "@/lib/seo/developer-guide";
import { SITE_ORIGIN } from "@/lib/seo";

describe("maintained developer Markdown alternate", () => {
  it("serves canonical frontmatter and advertises the alternate in HTML metadata", async () => {
    const response = GET();
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(response.headers.get("link")).toBe('</developers>; rel="canonical"');
    expect(await response.text()).toMatch(new RegExp(`^---\\ntitle: .+\\ndescription: .+\\ncanonical: ${SITE_ORIGIN}/developers\\n---`));
    expect(metadata.alternates).toEqual({
      canonical: "/developers",
      types: { "text/markdown": "/developers.md" },
    });
  });

  it("renders every maintained section, resource and quickstart in both formats", async () => {
    const markdown = await GET().text();
    const html = renderToStaticMarkup(DevelopersPage());
    for (const { id, title, body } of DEVELOPER_GUIDE.sections) {
      expect(html).toContain(`id="${id}"`);
      expect(html).toContain(body);
      expect(markdown).toContain(`## ${title}\n\n${body}`);
    }
    for (const [title, path] of DEVELOPER_GUIDE.resources) {
      expect(html).toContain(`href="${path}"`);
      expect(markdown).toContain(`[${title}](${new URL(path, SITE_ORIGIN)})`);
    }
    expect(markdown).toContain(DEVELOPER_GUIDE.quickstart);
    expect(html).toContain("curl -s");
    expect(html).toContain('href="/developers.md"');
  });
});
