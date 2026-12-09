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
  { uri: "sigrank://docs/contact", name: "Contact SignalAF", description: "How to contact the SignalAF team: public email address, contact form, support, feedback, questions, partnerships and bug reports", mimeType: "text/plain" },
  { uri: "sigrank://docs/developers", name: "SignalAF Developer Guide", description: "API and MCP setup, authentication boundaries and public integration quickstart", mimeType: "text/markdown" },
];

export async function readPublicDocument(uri: string) {
  if (!PUBLIC_URIS.has(uri)) return null;
  if (uri === "sigrank://docs/developers") return { contents: [{ uri, mimeType: "text/markdown", text: developerGuideMarkdown() }] };
  if (uri === "sigrank://docs/contact") return { contents: [{ uri, mimeType: "text/plain", text:
    `Contact SignalAF\nContact the SignalAF team for questions, feedback, partnerships, or bug reports.\nPublic email: ${PUBLIC_CONTACT_EMAIL}\nEmail link: mailto:${PUBLIC_CONTACT_EMAIL}\nContact form: https://signalaf.com/contact\nSelf-serve: https://signalaf.com/settings, https://signalaf.com/privacy, https://signalaf.com/terms\nPublic source: https://signalaf.com/contact`,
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

const STOPWORDS = new Set(("a an and are as at be by can do does for from how i in is it me my of on or our the to us we what when where which who why with you your").split(" "));
const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]{2,}|[Υυ]/gu) ?? [];
/** Singular form for plain plurals only: classes -> class, metrics -> metric; analysis, class, status stay. */
function stem(word: string) {
  if (word.length <= 3) return word;
  if (word.endsWith("sses")) return word.slice(0, -2);
  if (word.endsWith("s") && !/(ss|is|us)$/.test(word)) return word.slice(0, -1);
  return word;
}
const WEIGHTS = [8, 3, 1] as const;

/** Whole-word hits score fully (title > description > body); a prefix or substring hit scores a quarter, so earlier loose matches still return. */
function scoreDocument(terms: string[], name: string, description: string, text: string) {
  const fields = [name, description, text].map((value) => ({
    lower: value.toLowerCase(),
    set: new Set(words(value).flatMap((word) => [word, stem(word)])),
  }));
  return terms.reduce((total, term) => total + fields.reduce((sum, field, index) =>
    sum + (field.set.has(term) ? WEIGHTS[index] : field.lower.includes(term) ? WEIGHTS[index] / 4 : 0), 0), 0);
}

export async function searchPublicDocuments(query: string, limit = 5, options: { pathPrefix?: string } = {}) {
  const raw = [...new Set(words(query))].slice(0, 32);
  const meaningful = raw.filter((term) => !STOPWORDS.has(term));
  const terms = [...new Set((meaningful.length ? meaningful : raw).map(stem))];
  const pathMatches = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);
  if (!terms.length) return [];
  const prefix = options.pathPrefix && options.pathPrefix !== "/" ? options.pathPrefix.replace(/\/+$/, "") : "";
  const matches = await Promise.all(DOC_RESOURCES.map(async (resource) => {
    const url = SOURCE_URLS[resource.uri];
    if (prefix && !pathMatches(new URL(url).pathname, prefix)) return null;
    const document = await readPublicDocument(resource.uri);
    const text = document?.contents.map((content) => content.text).join("\n") ?? "";
    const score = scoreDocument(terms, resource.name, resource.description, text);
    const lower = text.toLowerCase();
    const found = terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0);
    const first = found.length ? Math.min(...found) : 0;
    return { uri: resource.uri, name: resource.name, description: resource.description, score,
      excerpt: text.slice(Math.max(0, first - 80), Math.max(0, first - 80) + 700), url };
  }));
  return matches.filter((match): match is NonNullable<typeof match> => match !== null && match.score > 0)
    .sort((a, b) => b.score - a.score || a.uri.localeCompare(b.uri))
    .slice(0, Math.max(1, Math.min(7, Math.floor(limit))));
}
