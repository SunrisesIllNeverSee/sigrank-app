/**
 * app/faq/page.tsx — Frequently Asked Questions.
 *
 * Targets the exact intent queries from the Perplexity conversation:
 * "Who is the best AI user?", "How do I measure up?", "Is there an AI user
 * leaderboard?", "Am I an AI power user?", "What is token cascade efficiency?",
 * "How can I use AI more efficiently?", "What makes someone a top AI operator?"
 *
 * JSON-LD: breadcrumb + faqPage.
 */

import type { Metadata } from "next";
import Link from "next/link";
import { withOG } from "@/lib/seo";
import { WaveHero } from "@/components/ui/WaveHero";
import { JsonLd } from "@/components/seo/JsonLd";
import { EditorialWorkspaceFrame } from "@/components/live/EditorialWorkspaceFrame";
import { breadcrumb, faqPage } from "@/lib/jsonld";
import { FaqSection, faqGroupId } from "@/components/seo/FaqSection";
import { ALL_FAQS, FAQ_GROUPS } from "@/lib/seo/faq-data";

export const metadata: Metadata = withOG({
  title: "FAQ — SigRank",
  description:
    "Answers to the most common questions about AI operator performance: who is the best AI user, how to measure up, what is token cascade efficiency, and what makes a top AI operator.",
  path: "/faq",
});

export default function FaqPage() {
  return (
    <EditorialWorkspaceFrame
      topic="support"
      title="FAQ"
      hero={
        <WaveHero
          eyebrow="◈ FAQ"
          terminalText="FAQ"
          title="Frequently Asked Questions"
          subtitle={
            <>
              Answers to the most common questions about{" "}
              <span className="text-gold">AI operator performance</span> — who
              is the best, how to measure up, and what makes a top AI user.{" "}
              <span className="font-mono text-xs text-text-dim">
                Last updated: October 28, 2026
              </span>
            </>
          }
        />
      }
      rightTitle="META"
      right={
        <>
          <div className="mod">
            <div className="mini-h"><span className="sq" />FAQ</div>
            <div className="ws-kv">
              <div className="row"><span className="k">questions</span><span className="v">{ALL_FAQS.length}</span></div>
              <div className="row"><span className="k">updated</span><span className="v">Oct 28, 2026</span></div>
            </div>
            <p className="ws-note" style={{ marginTop: 8 }}>
              Common questions about AI operator performance — who is the best,
              how to measure up, what makes a top AI user.
            </p>
          </div>
        </>
      }
      status={<>FAQ · SIGNALAF × SIGRANK</>}
      pageContents={
        <nav className="ws-nav" aria-label="Sections on this page">
          {FAQ_GROUPS.map((g) => (
            <a key={g.label} href={"#" + faqGroupId("faq", g.label)}>{g.label}</a>
          ))}
          <a href="#explore-further">Explore further</a>
        </nav>
      }
    >
    <div className="ws-doc mx-auto flex max-w-5xl flex-col gap-8 py-2">
      <JsonLd
        allowFaqPage
        data={[
          breadcrumb([{ name: "FAQ", path: "/faq" }]),
          faqPage(ALL_FAQS),
        ]}
      />

      {/* ── FAQ: the basics + the /sigrank categories ── */}
      <FaqSection
        faqs={ALL_FAQS}
        groups={FAQ_GROUPS}
        title="Questions, answered."
        intro="Who's at the top, how the leaderboard ranks operators, how the score works, and what never leaves your machine."
      />

      {/* ── Related pages ── */}
      <section id="explore-further" className="flex flex-col gap-3">
        <h2 className="font-mono text-base font-bold text-text-primary">
          Explore further
        </h2>
        <ul className="flex flex-col gap-2 font-sans text-sm leading-relaxed text-text-secondary">
          <li>
            <Link
              href="/board/all"
              className="text-gold underline-offset-2 hover:underline"
            >
              /board/all
            </Link>{" "}
            — the live AI operator leaderboard.
          </li>
          <li>
            <Link
              href="/score"
              className="text-gold underline-offset-2 hover:underline"
            >
              /score
            </Link>{" "}
            — paste your token stats and get your Υ Yield + class tier.
          </li>
          <li>
            <Link
              href="/methodology"
              className="text-gold underline-offset-2 hover:underline"
            >
              /methodology
            </Link>{" "}
            — the full methodology behind the SigRank Index.
          </li>
          <li>
            <Link
              href="/metrics/cache-hit-rate"
              className="text-gold underline-offset-2 hover:underline"
            >
              /metrics/cache-hit-rate
            </Link>{" "}
            — why cache hit rate is the highest-leverage AI coding metric.
          </li>
          <li>
            <Link
              href="/token-telemetry"
              className="text-gold underline-offset-2 hover:underline"
            >
              /token-telemetry
            </Link>{" "}
            — real-time token telemetry for AI operators.
          </li>
          <li>
            <Link
              href="/alternatives/ccusage-alternatives"
              className="text-gold underline-offset-2 hover:underline"
            >
              /alternatives/ccusage-alternatives
            </Link>{" "}
            — alternatives to ccusage for AI token tracking.
          </li>
        </ul>
      </section>
    </div>
    </EditorialWorkspaceFrame>
  );
}
