/**
 * app/fieldhub/page.tsx — Field Hub.
 *
 * Section landing page for SigRank's academic field analysis and
 * dataset publications. Two entry points:
 *   - Field Analysis (→ /field) — the full article
 *   - State of the Index  (→ /research) — the dataset landing page
 */

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { fieldhubPageEnabled } from "@/lib/flags";
import { withOG } from "@/lib/seo";
import { SITE_ORIGIN } from "@/lib/seo";
import { getFieldAnalysis } from "@/lib/analytics/field-data";
import { JsonLd } from "@/components/seo/JsonLd";
import { WaveHero } from "@/components/ui/WaveHero";
import { breadcrumb, faqPage } from "@/lib/jsonld";
import { FaqSection } from "@/components/seo/FaqSection";
import { FIELDHUB_FAQS } from "@/lib/seo/page-faqs";
import { FieldWorkspaceFrame } from "@/components/field/FieldWorkspaceFrame";

export const metadata: Metadata = withOG({
  title: "Field Hub — SigRank Research",
  description:
    "The academic field analysis and dataset publication hub for SigRank: Field Analysis of AI operator token efficiency and the State of the Index dataset.",
  path: "/fieldhub",
});

export const revalidate = 3600;

export default async function FieldHubPage() {
  // `fieldhub-page` PostHog flag (fails open) — the page 404s only on an
  // explicit off; evaluation runs on each ISR revalidation.
  if (!(await fieldhubPageEnabled())) notFound();

  const data = await getFieldAnalysis();
  const { meta } = data;

  const collectionPage = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "Field Hub — SigRank Research",
    description:
      "The academic field analysis and dataset publication hub for SigRank.",
    url: `${SITE_ORIGIN}/fieldhub`,
    isPartOf: { "@id": `${SITE_ORIGIN}/#website` },
    hasPart: [
      {
        "@type": "Article",
        name: "AI Operator Field Analysis — The True Distribution of Token Efficiency",
        url: `${SITE_ORIGIN}/field`,
      },
      {
        "@type": "Article",
        name: "State of the Index — AI Operator Token Efficiency",
        url: `${SITE_ORIGIN}/research`,
      },
    ],
  };

  return (
    <FieldWorkspaceFrame
      title="FIELD HUB"
      current="fieldhub"
      hero={
        <WaveHero
          eyebrow="📊 SigRank Research"
          terminalText="FIELD HUB"
          title="Field Hub"
        />
      }
      rightTitle="FIELD FAMILY"
      right={
        <>
          <div className="mod">
            <div className="mini-h"><span className="sq" />SNAPSHOT</div>
            <div className="ws-kv">
              <div className="row"><span className="k">analyzed</span><span className="v acc">{meta.operators_included.toLocaleString()}</span></div>
              <div className="row"><span className="k">collected</span><span className="v">{meta.total_scraped.toLocaleString()}</span></div>
              <div className="row"><span className="k">median Υ</span><span className="v acc">{meta.medians.yield.toFixed(2)}</span></div>
            </div>
          </div>
          <div className="mod">
            <div className="mini-h"><span className="sq" />PRIMARY SOURCES</div>
            <nav className="ws-nav">
              <Link href="/field">Field Analysis</Link>
              <Link href="/research">State of the Index / Data</Link>
              <Link href="/blog">Published analysis</Link>
            </nav>
          </div>
        </>
      }
      status={<>FIELD HUB · {meta.operators_included.toLocaleString()} ANALYZED OPERATORS · SIGNALAF × SIGRANK · MO§ES™</>}
    >
      <div className="ws-doc ws-article-list ws-field-index">
        {/* lede moved out of the pinned masthead (owner 2026-10-17) */}
        <p className="ws-hero-lede">
          The academic research hub for SigRank: field analysis and dataset
          findings on AI operator efficiency, volume versus yield, and
          outlier detection. Each entry is a primary source. Field Analysis
          presents the full visual study; State of the Index provides the
          underlying dataset, DOI, citation, and downloadable files.
        </p>
      <JsonLd
        data={[
          collectionPage,
          breadcrumb([{ name: "Field Hub", path: "/fieldhub" }]),
          faqPage(FIELDHUB_FAQS),
        ]}
      />

      {/* Shared editorial index format — same row structure as Articles and Blog. */}
      <div className="blog-index" id="ws-page-field-index">
        <Link id="ws-page-field-analysis" href="/field" className="blog-feature group">
            <div className="blog-row-main">
              <div className="blog-kicker">FEATURED · FIELD RESEARCH</div>
              <h2>Field Analysis</h2>
              <p>
                The true distribution of token efficiency across{" "}
                {meta.operators_included.toLocaleString()} AI operators, with
                outliers separated, comparing how the field ranks by volume
                with what its Yield reveals.
              </p>
            </div>
            <span className="blog-read">READ FIELD ANALYSIS →</span>
          </Link>
        <div className="blog-list">
          <Link id="ws-page-state-index" href="/research" className="blog-row group">
            <div className="blog-row-main">
              <span className="blog-kicker">SigRank Index</span>
              <h2>State of the Index</h2>
              <p>
                The primary anonymized seed dataset covers 1,628 operators
                across 17 platforms and 3,304 models, with 9.07Q total tokens.
                It was scraped from tokscale.ai on 2026-07-13, is not signed,
                and is available on Zenodo at DOI 10.5281/zenodo.21900519 under
                CC-BY-4.0.
              </p>
            </div>
            <div className="blog-row-meta"><span className="arrow">↗</span></div>
          </Link>
          <Link href="/science" className="blog-row group">
            <div className="blog-row-main">
              <h2>Academic Foundation · Science</h2>
              <p>The Conservation Law of Commitment, Commitment Theory, MO§ES™ architecture, and published research deposits.</p>
            </div>
            <div className="blog-row-meta"><span className="arrow">↗</span></div>
          </Link>
          <Link href="/about" className="blog-row group">
            <div className="blog-row-main">
              <h2>About</h2>
              <p>How SigRank evaluates AI operators using privacy-preserving token telemetry, platform-neutral metrics, and operator-owned profiles.</p>
            </div>
            <div className="blog-row-meta"><span className="arrow">↗</span></div>
          </Link>
        </div>
      </div>
      <FaqSection faqs={FIELDHUB_FAQS} />
      </div>
    </FieldWorkspaceFrame>
  );
}
