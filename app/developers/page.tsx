import type { Metadata } from "next";
import Link from "next/link";
import { withOG } from "@/lib/seo";
import { DEVELOPER_GUIDE } from "@/lib/seo/developer-guide";

export const metadata: Metadata = {
  ...withOG({
    title: "SigRank SignalAF API — Developer, MCP & CLI Docs",
    description: DEVELOPER_GUIDE.description,
    path: "/developers",
  }),
  alternates: {
    canonical: "/developers",
    types: { "text/markdown": "/developers.md" },
  },
};

export default function DevelopersPage() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-12">
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-gold">
        SignalAF developers
      </p>
      <h1 className="mt-3 font-mono text-3xl font-bold text-text-primary sm:text-4xl">
        {DEVELOPER_GUIDE.title}
      </h1>
      <p className="mt-4 max-w-3xl font-sans text-base leading-relaxed text-text-secondary">
        {DEVELOPER_GUIDE.introduction}
      </p>
      <p className="mt-3 font-sans text-sm text-text-secondary">
        <Link href="/developers.md" className="text-gold hover:text-text-primary">Read as Markdown</Link>
      </p>

      <section className="mt-10">
        <h2 className="font-mono text-xl font-bold text-text-primary">Quickstart</h2>
        <div className="mt-4 space-y-3 rounded-lg border border-bg-border bg-bg-surface p-5">
          <pre className="overflow-x-auto font-mono text-sm text-text-secondary">{DEVELOPER_GUIDE.quickstart}</pre>
        </div>
      </section>

      <section className="mt-10">
        <h2 className="font-mono text-xl font-bold text-text-primary">Developer resources</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {DEVELOPER_GUIDE.resources.map(([title, href, desc]) => (
            <Link key={href} href={href} className="rounded-lg border border-bg-border bg-bg-surface p-4 transition-colors hover:border-gold/50">
              <h3 className="font-mono text-sm font-bold text-text-primary">{title}</h3>
              <p className="mt-2 font-sans text-sm text-text-secondary">{desc}</p>
            </Link>
          ))}
        </div>
      </section>

      {DEVELOPER_GUIDE.sections.map(({ id, title, body }) => (
        <section key={id} id={id} className="mt-10 scroll-mt-24">
          <h2 className="font-mono text-xl font-bold text-text-primary">{title}</h2>
          <p className="mt-3 font-sans text-sm leading-relaxed text-text-secondary">{body}</p>
        </section>
      ))}
    </div>
  );
}
