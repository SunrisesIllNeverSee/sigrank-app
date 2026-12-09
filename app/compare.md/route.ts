import { compareMarkdown } from "@/lib/seo/compare-data";

export function GET() {
  return new Response(compareMarkdown(), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      Link: '</compare>; rel="canonical"',
    },
  });
}
