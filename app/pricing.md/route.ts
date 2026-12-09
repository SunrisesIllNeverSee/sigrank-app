import { pricingMarkdown } from "@/lib/seo/pricing-data";

export function GET() {
  return new Response(pricingMarkdown(), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      Link: '</pricing>; rel="canonical"',
    },
  });
}
