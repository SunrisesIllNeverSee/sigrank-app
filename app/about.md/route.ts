import { aboutMarkdown } from "@/lib/seo/about-data";

export function GET() {
  return new Response(aboutMarkdown(), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      Link: '</about>; rel="canonical"',
    },
  });
}
