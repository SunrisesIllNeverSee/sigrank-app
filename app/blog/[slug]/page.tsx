/**
 * app/blog/[slug]/page.tsx — Long-form article renderer.
 *
 * Reads markdown from content/blog/<slug>.md, parses frontmatter with
 * gray-matter, renders with react-markdown + remark-gfm (tables, strikethrough).
 * Server component, ISR (1h). Not in the nav — preview mode.
 */

import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import { notFound } from "next/navigation";
import { readdir, readFile } from "fs/promises";
import { join } from "path";
import matter from "gray-matter";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { stripHtmlTags } from "@/lib/editorial/strip-tags";
import { withOG, TITLE_BUDGET, AUTHOR_NAME } from "@/lib/seo";
import { JsonLd } from "@/components/seo/JsonLd";
import { breadcrumb, articleJsonLd } from "@/lib/jsonld";
import { BlogWorkspaceFrame } from "@/components/blog/BlogWorkspaceFrame";

const CONTENT_DIR = join(process.cwd(), "content", "blog");

/** YAML dates parse to Date; keep a date-only value date-only (no fake time). */
function isoDate(v: string | Date | undefined): string {
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
  }
  return v ?? "";
}

async function getPost(slug: string) {
  const post = await readPost(slug);
  const seoTitle = post?.frontmatter.seo_title?.trim();
  if (seoTitle && seoTitle.length > TITLE_BUDGET) {
    // Fail the build rather than ship an over-budget <title>.
    throw new Error(
      `blog/${slug}: seo_title is ${seoTitle.length} chars (budget ${TITLE_BUDGET})`,
    );
  }
  return post;
}

async function readPost(slug: string) {
  try {
    const raw = await readFile(join(CONTENT_DIR, `${slug}.md`), "utf-8");
    const { data, content } = matter(raw);
    return {
      frontmatter: data as {
        title?: string;
        description?: string;
        timestamp?: string | Date;
        /** Last substantive revision (YAML date). Absent → dateModified = timestamp. */
        modified?: string | Date;
        /** Meta/OG description (~120–158 chars). Absent → `description`.
         *  `description` stays the visible lede on the post + /articles. */
        seo_description?: string;
        /** Exact <title> when `title` is a long headline (keep ≤ TITLE_BUDGET). Absent → withOG fits `title` automatically. */
        seo_title?: string;
        /** Raster share image (PNG/JPG) when `hero` is SVG — social cards reject SVG. */
        og_image?: string;
        author?: string;
        tags?: string[];
        hero?: string;
        doi?: string;
        type?: string;
      },
      content,
    };
  } catch {
    return null;
  }
}

export async function generateStaticParams() {
  try {
    const files = await readdir(CONTENT_DIR);
    return files
      .filter((f) => f.endsWith(".md"))
      .map((f) => ({ slug: f.replace(/\.md$/, "") }));
  } catch {
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = await getPost(slug);
  if (!post) return {};
  const fm = post.frontmatter;
  const title = fm.title ?? slug;
  const description = fm.seo_description ?? fm.description ?? "";
  const shareImage = fm.og_image ?? fm.hero;
  const published = isoDate(fm.timestamp);
  return withOG({
    title,
    titleAbsolute: fm.seo_title?.trim() || undefined,
    description,
    path: `/blog/${slug}`,
    ...(shareImage ? { ogImage: { url: shareImage, alt: title } } : {}),
    ...(published
      ? {
          article: {
            publishedTime: published,
            modifiedTime: isoDate(fm.modified) || published,
            authors: [AUTHOR_NAME],
            section: fm.type === "article" ? "Articles" : "Blog",
            tags: (fm.tags ?? []).filter((t) => t !== "article"),
          },
        }
      : {}),
  });
}

export const revalidate = 86400;

/** Build navigation from the same source-line positions as react-markdown headings.
 * No fabricated content, and no headings are added/removed from the article.
 */
function markdownSectionIndex(content: string): { id: string; label: string }[] {
  const lines = content.split(/\r?\n/);
  let fence: string | null = null;
  const found: { id: string; label: string }[] = [];
  lines.forEach((line, index) => {
    const trimmed = line.trimStart();
    const marker = trimmed.match(/^(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1][0];
      else if (marker[1][0] === fence) fence = null;
      return;
    }
    if (fence) return;
    const heading = line.match(/^ {0,3}#{1,2}\s+(.+?)\s*#*\s*$/);
    if (!heading) return;
    const label = stripHtmlTags(
      heading[1]
        .replace(/!?(?:\[([^\]]+)\])\([^)]*\)/g, "$1")
        .replace(/[`*_~]/g, ""),
    ).trim();
    if (label) found.push({ id: `article-section-${index + 1}`, label });
  });
  return found.slice(0, 24);
}

// ─── Custom ReactMarkdown components ────────────────────────────────────────
// Route inline markdown images through next/image for optimization (WebP,
// responsive srcset, lazy loading). Without this, react-markdown renders
// raw <img> tags that bypass Next.js image optimization entirely.
const markdownComponents: Components = {
  img: ({ src, alt, title }) => {
    if (!src || typeof src !== "string") return null;
    // SVGs bypass next/image — it blocks them by default (XSS policy)
    // and SVGs are vector graphics that don't need raster optimization.
    if (src.endsWith(".svg")) {
      // eslint-disable-next-line @next/next/no-img-element
      return (
        <img
          src={src}
          alt={alt ?? ""}
          title={title}
          width={1200}
          height={800}
          className="h-auto w-full rounded-lg border border-bg-border my-6"
          loading="lazy"
        />
      );
    }
    // Only optimize local images (skip external URLs — those go through
    // next/image's remote patterns config separately)
    const isLocal = src.startsWith("/") || src.startsWith("./") || !src.startsWith("http");
    if (!isLocal) {
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={src} alt={alt ?? ""} loading="lazy" />;
    }
    // Normalize relative paths
    const imgSrc = src.startsWith("./") ? src.slice(1) : src;
    return (
      <Image
        src={imgSrc}
        alt={alt ?? ""}
        title={title}
        width={1200}
        height={800}
        className="h-auto w-full rounded-lg border border-bg-border my-6"
        loading="lazy"
      />
    );
  },
  iframe: ({ src, width, height, style, loading }) => {
    if (!src || typeof src !== "string") return null;
    return (
      <iframe
        src={src}
        width={width ?? "100%"}
        height={height ?? "600"}
        style={style ? { border: "1px solid #332d20", borderRadius: "8px", margin: "16px 0" } : undefined}
        loading={loading ?? "lazy"}
        title="SigRank dashboard"
      />
    );
  },
  // Markdown `#` headings render as <h2> — the page already has an <h1> for the
  // blog title (line ~212). Without this override, every `#` section in the
  // markdown becomes a duplicate <h1>, which is an SEO structural error.
  h1: ({ node, children }) => (
    <h2 id={node?.position?.start.line ? `article-section-${node.position.start.line}` : undefined}
      className="font-sans text-xl font-bold leading-tight text-text-primary md:text-2xl mt-8 mb-4">
      {children}
    </h2>
  ),
  h2: ({ node, children }) => (
    <h2 id={node?.position?.start.line ? `article-section-${node.position.start.line}` : undefined}>
      {children}
    </h2>
  ),
};

export default async function BlogPost({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = await getPost(slug);
  if (!post) notFound();

  const { frontmatter, content } = post;
  const title = frontmatter.title ?? slug;
  const description = frontmatter.description ?? "";
  const date = isoDate(frontmatter.timestamp);
  const modified = isoDate(frontmatter.modified);
  const hero = frontmatter.hero;

  const articleLd = articleJsonLd({
    path: `/blog/${slug}`,
    title,
    description: frontmatter.seo_description ?? description,
    datePublished: date,
    dateModified: modified || date,
    image: frontmatter.og_image ?? hero ?? "/og-v2.png",
    type: frontmatter.type === "article" ? "Article" : "BlogPosting",
    section: frontmatter.type === "article" ? "Articles" : "Blog",
    keywords: frontmatter.tags,
  });

  return (
    <BlogWorkspaceFrame
      section={frontmatter.type === "article" ? "articles" : "blog"}
      articleTitle={title}
      doi={frontmatter.doi}
      pageSections={markdownSectionIndex(content)}
    >
      <article className="article-shell px-4 py-8 md:py-12">
      <JsonLd
        data={[
          articleLd,
          breadcrumb([
            { name: frontmatter.type === "article" ? "Articles" : "Blog", path: frontmatter.type === "article" ? "/articles" : "/blog" },
            { name: title, path: `/blog/${slug}` },
          ]),
        ]}
      />

      {/* Header — Forerunner-style: date, title, author */}
      <header className="mx-auto mb-8 flex max-w-[50rem] flex-col gap-3 px-6 pb-6">
        {date && (
          <p className="font-sans text-sm text-text-muted">
            {new Date(date).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}
          </p>
        )}
        <h1 className="font-sans text-2xl font-bold leading-tight text-text-primary md:text-3xl">
          {title}
        </h1>
        {description && (
          <p className="font-sans text-base leading-relaxed text-text-muted">
            {description}
          </p>
        )}
        <p className="font-sans text-sm text-text-secondary pt-1">
          <span className="font-medium text-text-primary">Deric J. McHenry</span>
          <span className="text-text-dim"> · Founder, MO§ES™ Research</span>
        </p>
      </header>

      {/* Hero image */}
      {hero && (
        <div className="mx-auto mb-8 max-w-[50rem] px-6">
          <div className="overflow-hidden rounded-xl border border-bg-border">
            <Image
              src={hero}
              alt={title}
              width={1200}
              height={630}
              priority
              sizes="(max-width: 768px) 100vw, 1200px"
              className="h-auto w-full object-cover"
            />
          </div>
        </div>
      )}

      {/* Markdown body */}
      <div className="prose-sigrank mt-2">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{content}</ReactMarkdown>
      </div>

      {/* ── Cross-links — contained within article width ── */}
      <section className="mx-auto mt-8 max-w-[50rem] px-6 border-t border-bg-border pt-6">
        <p className="font-sans text-sm text-text-muted">
          Related:{" "}
          <Link
            href="/metrics/yield-cascade"
            className="text-gold underline underline-offset-2"
          >
            Yield (Υ) Metric
          </Link>
          {" · "}
          <Link
            href="/field"
            className="text-gold underline underline-offset-2"
          >
            Field Analysis
          </Link>
          {" · "}
          <Link
            href="/guides/how-to-improve-your-yield"
            className="text-gold underline underline-offset-2"
          >
            How to Improve Your Yield
          </Link>
        </p>
      </section>
      </article>
    </BlogWorkspaceFrame>
  );
}
