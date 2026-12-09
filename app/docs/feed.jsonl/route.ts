import { publicDocumentationItems } from "@/lib/agent-docs/catalog";

export async function GET() {
  const items = await publicDocumentationItems();
  return new Response(`${items.map((item) => JSON.stringify(item)).join("\n")}\n`, {
    headers: { "Content-Type": "application/x-jsonlines; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
