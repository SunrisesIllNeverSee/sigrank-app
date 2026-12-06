import { developerGuideMarkdown } from "@/lib/seo/developer-guide";

export function GET() {
  return new Response(developerGuideMarkdown(), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      Link: '</developers>; rel="canonical"',
    },
  });
}
