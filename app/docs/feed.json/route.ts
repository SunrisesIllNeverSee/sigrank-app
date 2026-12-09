import { publicDocumentationItems } from "@/lib/agent-docs/catalog";

export async function GET() {
  const items = await publicDocumentationItems();
  return Response.json({ "@context": "https://schema.org", "@type": "DataFeed",
    name: "SignalAF public reference documentation", url: "https://signalaf.com/docs/feed.json",
    dataFeedElement: items.map((item) => ({ "@type": "DataFeedItem", item })),
  }, { headers: { "Cache-Control": "public, max-age=3600" } });
}
