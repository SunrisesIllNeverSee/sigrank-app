import { faqMarkdown } from "@/lib/seo/faq-data";

export function GET() {
  return new Response(faqMarkdown(), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      Link: '</faq>; rel="canonical"',
    },
  });
}
