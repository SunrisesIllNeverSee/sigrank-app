import { HOME_MARKDOWN } from "@/lib/seo/home-markdown";

export function GET() {
  return new Response(HOME_MARKDOWN, {
    headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
