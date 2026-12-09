import { RESOURCES, readResource } from "@/lib/mcp/resources";
import { PUBLIC_CONTACT_EMAIL } from "@/lib/identity/public-contact";
import { developerGuideMarkdown } from "@/lib/seo/developer-guide";

const PUBLIC_URIS = new Set([
  "sigrank://standard", "sigrank://standard/schema", "sigrank://methodology",
  "sigrank://metrics", "sigrank://platforms", "sigrank://formulas", "sigrank://classes",
  "sigrank://docs/contact",
  "sigrank://docs/developers",
]);

const SOURCE_URLS: Record<string, string> = {
  "sigrank://standard": "https://signalaf.com/standard",
  "sigrank://standard/schema": "https://signalaf.com/standard/sigrank-operator-record-v0.1.schema.json",
  "sigrank://methodology": "https://signalaf.com/methodology",
  "sigrank://metrics": "https://signalaf.com/metrics",
  "sigrank://platforms": "https://signalaf.com/platforms",
  "sigrank://formulas": "https://signalaf.com/methodology",
  "sigrank://classes": "https://signalaf.com/methodology",
  "sigrank://docs/contact": "https://signalaf.com/contact",
  "sigrank://docs/developers": "https://signalaf.com/developers",
};
export const DOC_RESOURCES = [
  ...RESOURCES.filter((resource) => PUBLIC_URIS.has(resource.uri)),
  { uri: "sigrank://docs/contact", name: "Contact SignalAF", description: "Published public email and contact form", mimeType: "text/plain" },
  { uri: "sigrank://docs/developers", name: "SignalAF Developer Guide", description: "API and MCP setup, authentication boundaries and public integration quickstart", mimeType: "text/markdown" },
];

export async function readPublicDocument(uri: string) {
  if (!PUBLIC_URIS.has(uri)) return null;
  if (uri === "sigrank://docs/developers") return { contents: [{ uri, mimeType: "text/markdown", text: developerGuideMarkdown() }] };
  if (uri === "sigrank://docs/contact") return { contents: [{ uri, mimeType: "text/plain", text:
    `Contact SignalAF\nPublic email: ${PUBLIC_CONTACT_EMAIL}\nEmail link: mailto:${PUBLIC_CONTACT_EMAIL}\nContact form: https://signalaf.com/contact\nPublic source: https://signalaf.com/contact`,
  }] };
  return readResource(uri);
}

export async function publicDocumentationItems() {
  return Promise.all(DOC_RESOURCES.map(async (resource) => ({
    "@context": "https://schema.org", "@type": "TechArticle", "@id": resource.uri,
    name: resource.name, url: SOURCE_URLS[resource.uri],
    description: resource.description,
    text: (await readPublicDocument(resource.uri))?.contents.map((item) => item.text).join("\n"),
  })));
}

export async function searchPublicDocuments(query: string, limit = 5) {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 32);
  if (!terms.length) return [];
  const matches = await Promise.all(DOC_RESOURCES.map(async (resource) => {
    const document = await readPublicDocument(resource.uri);
    const text = document?.contents.map((content) => content.text).join("\n") ?? "";
    const haystack = `${resource.name} ${resource.description} ${text}`.toLowerCase();
    const score = terms.filter((term) => haystack.includes(term)).length;
    const first = text.toLowerCase().indexOf(terms.find((term) => text.toLowerCase().includes(term)) ?? "");
    return { uri: resource.uri, name: resource.name, description: resource.description, score,
      excerpt: text.slice(Math.max(0, first - 80), Math.max(0, first - 80) + 700),
      url: SOURCE_URLS[resource.uri] };
  }));
  return matches.filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score || a.uri.localeCompare(b.uri))
    .slice(0, Math.max(1, Math.min(7, Math.floor(limit))));
}
