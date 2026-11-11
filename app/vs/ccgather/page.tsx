/**
 * app/vs/ccgather/page.tsx — "SigRank vs ccgather".
 *
 * ccgather is an open-source, Claude Code-only leaderboard with country
 * leagues and a community layer; it ranks by token and cost totals and says
 * itself that token usage is not a skill measure. SigRank ranks by Υ Yield.
 * Competitor facts: ccgather.com and github.com/DHxWhy/CCgather, read
 * 2026-11-11. SigRank numbers: public board via analyst MCP, same day.
 *
 * RSC only — no client JS. Metric names follow lib/identity/canon-ids.ts.
 */

import type { Metadata } from "next";
import Link from "next/link";
import { withOG } from "@/lib/seo";
import { JsonLd } from "@/components/seo/JsonLd";
import { breadcrumb, faqPage, comparisonArticle } from "@/lib/jsonld";
import { WaveHero } from "@/components/ui/WaveHero";

const AS_OF = "11 November 2026";

export const metadata: Metadata = withOG({
  title: "SigRank vs ccgather — Claude Code Community Board vs Yield Board",
  description:
    "ccgather is an open-source Claude Code leaderboard with country leagues and levels; SigRank ranks operators by Υ Yield. What each measures, a worked example, and how to join both.",
  path: "/vs/ccgather",
});

const COMPARE_ROWS: { feature: string; ccgather: string; sigrank: string }[] = [
  {
    feature: "What the board orders by",
    ccgather: "Token and cost totals for Claude Code usage",
    sigrank: "Υ Yield, published with Leverage, Velocity, SNR, 10xDEV and Scale V",
  },
  {
    feature: "Scope",
    ccgather: "Claude Code (its README and homepage)",
    sigrank: "Token pillars from local logs; platform shown per row",
  },
  {
    feature: "Grouping",
    ccgather: "Global board plus country leagues; 7D, 30D and All views",
    sigrank: "7d, 30d, 90d and all-time windows; no country league",
  },
  {
    feature: "Progression",
    ccgather: "10 levels (Rookie to Immortal) and 27 badges",
    sigrank: "Class tiers and computed archetypes",
  },
  {
    feature: "Community features",
    ccgather: "Multilingual posts with AI translation, 3D globe, activity heatmap, PWA push",
    sigrank: "Operator profiles and head-to-head compare",
  },
  {
    feature: "Licence",
    ccgather: "Apache 2.0, source on GitHub",
    sigrank: "Public app source; see the repository for terms",
  },
  {
    feature: "Sign-up and sync",
    ccgather: "GitHub sign-in, npx ccgather, optional daily auto-submit",
    sigrank: "Connect code from Settings, npx sigrank enroll, npx sigrank submit",
  },
  {
    feature: "Stated view of token totals",
    ccgather: "“Token usage is NOT a measure of skill” (its README)",
    sigrank: "Totals are context; Yield is the ranking measure",
  },
];

const FAQS: { question: string; answer: string }[] = [
  {
    question: "Do ccgather and SigRank disagree about token counts?",
    answer:
      "Not on the philosophy. ccgather's README says token usage is not a measure of skill and frames the number as exploration and passion. SigRank agrees that a total says little about skill, and adds a ratio-based measure so the efficiency question has an answer too.",
  },
  {
    question: "I use Claude Code only. Is there any reason to add SigRank?",
    answer:
      "Yes, if you want to know how well your cached context is being reused. ccgather will tell you how much you used and where you stand in your country; Yield, Leverage and Velocity tell you what each fresh input token bought.",
  },
  {
    question: "Does SigRank have country leagues or a community feed?",
    answer:
      "No. SigRank has no country grouping and no translated community posts. If belonging to a national league or a multilingual community matters to you, ccgather offers that and SigRank does not.",
  },
  {
    question: "Claude Code keeps only about 30 days of local logs. Does that matter?",
    answer:
      "ccgather's README states Claude Code keeps roughly 30 days of local data and recommends submitting about once a day, with an auto-submit option. The same applies to any tool reading those logs, so submit before older days expire. SigRank's CLI can be run on whatever schedule you choose.",
  },
  {
    question: "How big is the SigRank field compared with ccgather's?",
    answer:
      "Small. The ccgather homepage advertises users in 40+ countries; the SigRank public 30-day window held 7 operators when we read it on " +
      AS_OF +
      ". Treat SigRank percentiles as indicative until the field grows.",
  },
];

const hostLink = "text-gold underline underline-offset-2";

export default function VsCcgatherPage() {
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-8 py-2">
      <JsonLd
        data={[
          breadcrumb([
            { name: "Comparisons", path: "/vs" },
            { name: "SigRank vs ccgather", path: "/vs/ccgather" },
          ]),
          faqPage(FAQS),
          comparisonArticle({
            title: "SigRank vs ccgather — Claude Code Community Board vs Yield Board",
            description:
              "ccgather is an open-source Claude Code leaderboard with country leagues and levels; SigRank ranks operators by Υ Yield.",
            path: "/vs/ccgather",
          }),
        ]}
      />

      <WaveHero
        eyebrow="◈ SigRank vs ccgather"
        title="A Place to Gather, and a Ratio to Read"
        subtitle={
          <>
            ccgather is a free, open-source home for Claude Code users, with
            country leagues and a community. SigRank is a{" "}
            <span className="text-gold">measurement of operator efficiency</span>.
            They ask different things, and neither replaces the other.
          </>
        }
      />

      {/* What ccgather is */}
      <section className="flex flex-col gap-4">
        <h2 className="font-mono text-base font-bold text-text-primary">
          What ccgather is, as of {AS_OF}
        </h2>
        <p className="font-sans text-sm leading-relaxed text-text-secondary">
          <a href="https://ccgather.com" target="_blank" rel="noopener" className={hostLink}>
            ccgather.com
          </a>{" "}
          describes itself as a free, open-source Claude Code leaderboard and
          community, built as a solo side project by a non-developer in South
          Korea. Its{" "}
          <a
            href="https://github.com/DHxWhy/CCgather"
            target="_blank"
            rel="noopener"
            className={hostLink}
          >
            GitHub repository
          </a>{" "}
          is Apache 2.0 and shows commits within weeks of our reading, so it is
          actively maintained. It launched on Product Hunt on 2 February 2026.
        </p>
        <p className="font-sans text-sm leading-relaxed text-text-secondary">
          The board ranks users by tokens and cost, globally or within a
          country, over 7-day, 30-day or all-time views. Around that sit ten
          levels from Rookie to Immortal, 27 badges, a 3D globe, a GitHub-style
          activity heatmap, community posts with automatic translation, and a
          PWA with push notifications. You sign in with GitHub, run{" "}
          <span className="font-mono text-text-primary">npx ccgather</span>, and
          usage syncs; an <span className="font-mono text-text-primary">autosubmit</span>{" "}
          mode schedules a daily submission. Its README also explains why it
          exists: Claude Code keeps only about 30 days of local history, and
          the author wanted a durable record and a community around it.
        </p>
        <p className="font-sans text-sm leading-relaxed text-text-secondary">
          We did not verify the live user counts: the homepage counters were
          animating from zero when we fetched it, and its demo leaderboard uses
          placeholder names. The page advertises users in 40+ countries.
        </p>
        <p className="font-sans text-sm leading-relaxed text-text-muted">
          Sources: ccgather.com homepage and the DHxWhy/CCgather README, read{" "}
          {AS_OF}.
        </p>
      </section>

      {/* Where we agree */}
      <section className="flex flex-col gap-4">
        <h2 className="font-mono text-base font-bold text-text-primary">
          Where the two projects already agree
        </h2>
        <p className="font-sans text-sm leading-relaxed text-text-secondary">
          The ccgather README is direct about its own number: token usage is{" "}
          <em>not</em> a measure of skill, since more tokens can mean more
          attempts and more exploration. That is a fair reading, and it is the
          premise SigRank starts from. A board ordered by totals shows how much
          you did. It cannot show whether the work compounded. SigRank exists
          to fill that gap with ratios drawn from the same four logged
          quantities: input, output, cache-write and cache-read.
        </p>
      </section>

      {/* Comparison table */}
      <section className="flex flex-col gap-4">
        <h2 className="font-mono text-base font-bold text-text-primary">
          Comparison at a glance
        </h2>
        <div className="overflow-x-auto rounded-lg border border-bg-border bg-bg-surface">
          <table className="w-full border-collapse font-sans text-sm">
            <thead>
              <tr className="border-b border-bg-border bg-bg-elevated">
                <th className="px-4 py-3 text-left font-mono text-xs uppercase tracking-wide text-text-muted">
                  Aspect
                </th>
                <th className="px-4 py-3 text-left font-mono text-xs uppercase tracking-wide text-text-muted">
                  ccgather
                </th>
                <th className="px-4 py-3 text-left font-mono text-xs uppercase tracking-wide text-gold">
                  SigRank
                </th>
              </tr>
            </thead>
            <tbody>
              {COMPARE_ROWS.map((r) => (
                <tr key={r.feature} className="border-b border-bg-border-subtle last:border-0">
                  <td className="px-4 py-2.5 text-text-primary">{r.feature}</td>
                  <td className="px-4 py-2.5 text-text-secondary">{r.ccgather}</td>
                  <td className="px-4 py-2.5 font-medium text-gold">{r.sigrank}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Worked example */}
      <section className="flex flex-col gap-4">
        <h2 className="font-mono text-base font-bold text-text-primary">
          Worked example: two Claude Code habits, one total
        </h2>
        <p className="font-sans text-sm leading-relaxed text-text-secondary">
          Two <strong className="text-text-primary">hypothetical</strong> users each
          log exactly 1,000M tokens over thirty days, so a total-ordered board
          ranks them level. Canon: Leverage = cache_read / input; Velocity =
          output / input (output per fresh input, not speed); Υ Yield =
          Leverage × Velocity; SNR = output / (output + input).
        </p>
        <div className="overflow-x-auto rounded-lg border border-bg-border bg-bg-surface">
          <table className="w-full border-collapse font-sans text-sm">
            <thead>
              <tr className="border-b border-bg-border bg-bg-elevated">
                <th className="px-4 py-3 text-left font-mono text-xs uppercase tracking-wide text-text-muted">
                  Hypothetical, tokens in millions
                </th>
                <th className="px-4 py-3 text-left font-mono text-xs uppercase tracking-wide text-text-muted">
                  Sprinter
                </th>
                <th className="px-4 py-3 text-left font-mono text-xs uppercase tracking-wide text-gold">
                  Builder
                </th>
              </tr>
            </thead>
            <tbody className="text-text-secondary">
              <tr className="border-b border-bg-border-subtle">
                <td className="px-4 py-2.5 text-text-primary">Input / output</td>
                <td className="px-4 py-2.5">300 / 100</td>
                <td className="px-4 py-2.5">10 / 40</td>
              </tr>
              <tr className="border-b border-bg-border-subtle">
                <td className="px-4 py-2.5 text-text-primary">Cache-write / cache-read</td>
                <td className="px-4 py-2.5">100 / 500</td>
                <td className="px-4 py-2.5">50 / 900</td>
              </tr>
              <tr className="border-b border-bg-border-subtle">
                <td className="px-4 py-2.5 text-text-primary">Total</td>
                <td className="px-4 py-2.5">1,000</td>
                <td className="px-4 py-2.5">1,000</td>
              </tr>
              <tr className="border-b border-bg-border-subtle">
                <td className="px-4 py-2.5 text-text-primary">Leverage</td>
                <td className="px-4 py-2.5">1.67</td>
                <td className="px-4 py-2.5">90</td>
              </tr>
              <tr className="border-b border-bg-border-subtle">
                <td className="px-4 py-2.5 text-text-primary">Velocity</td>
                <td className="px-4 py-2.5">0.33</td>
                <td className="px-4 py-2.5">4</td>
              </tr>
              <tr className="border-b border-bg-border-subtle">
                <td className="px-4 py-2.5 text-text-primary">SNR</td>
                <td className="px-4 py-2.5">0.25</td>
                <td className="px-4 py-2.5">0.80</td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 text-text-primary">Υ Yield</td>
                <td className="px-4 py-2.5">0.56</td>
                <td className="px-4 py-2.5 font-medium text-gold">360</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="font-sans text-sm leading-relaxed text-text-secondary">
          Same total, same tool, different shape. The Sprinter keeps feeding
          the model fresh input and gets one output token for every three in.
          The Builder sends a tenth as much fresh input, reuses a large cache and
          gets four out for every one in. A total-based league sees a tie; Yield
          separates them by a factor of several hundred. That gap is what
          ccgather&apos;s own README says a token count cannot tell you.
        </p>
      </section>

      {/* Real data */}
      <section className="flex flex-col gap-4">
        <h2 className="font-mono text-base font-bold text-text-primary">
          What the live SigRank board looks like
        </h2>
        <p className="font-sans text-sm leading-relaxed text-text-secondary">
          Retrieved from the public{" "}
          <Link href="/board/30d" className={hostLink}>
            30-day board
          </Link>{" "}
          on {AS_OF} via the public analyst MCP. The field is small: 7 operators
          in the public view, 6 on the claimed-only view. Among the 7, Yield
          runs from about 37 (lowest) through a median near 3,037 to about
          141,155 (highest), and median SNR is about 0.79. A spread that wide on
          so few operators says the measure separates workflows; it does not
          yet say anything about the wider population of Claude Code users.
          The board does not publish per-row verification, so read rows as
          self-reported snapshots.
        </p>
      </section>

      {/* When to use which */}
      <section className="flex flex-col gap-4">
        <h2 className="font-mono text-base font-bold text-text-primary">
          Pick by what you are after
        </h2>
        <ul className="flex flex-col gap-2 font-sans text-sm leading-relaxed text-text-secondary">
          <li>
            <strong className="text-text-primary">Use ccgather</strong> for a
            durable log of Claude Code usage, a country league, levels and
            badges, a community in your language, or a codebase you can read
            and fork.
          </li>
          <li>
            <strong className="text-text-primary">Use SigRank</strong> to see how
            efficiently your fresh input turns into output and reuse, to compare
            workflows by ratio, or to track Yield across 7, 30 and 90 days.
          </li>
          <li>
            <strong className="text-text-primary">Use both</strong> if you want
            the community and the ratio: they read the same kind of local
            logs and do not interfere.
          </li>
        </ul>
        <p className="font-sans text-sm leading-relaxed text-text-secondary">
          Keep Yield in proportion. It describes token-processing patterns, not
          model quality or the value of what you shipped.
        </p>
      </section>

      {/* Setup */}
      <section className="flex flex-col gap-4">
        <h2 className="font-mono text-base font-bold text-text-primary">
          Using ccgather already? Enrol in SigRank next to it
        </h2>
        <p className="font-sans text-sm leading-relaxed text-text-secondary">
          Keep your ccgather daily auto-submit as it is. Sign in at
          signalaf.com, create a connect code in Settings, and run:
        </p>
        <div className="rounded-lg border border-bg-border bg-bg-surface p-5">
          <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-text-secondary">
            {`npx sigrank enroll             # bind this device
npx sigrank submit --dry-run   # inspect the payload first
npx sigrank submit             # publish a signed snapshot`}
          </pre>
        </div>
        <p className="font-sans text-sm leading-relaxed text-text-secondary">
          Want the numbers before enrolling? Paste your token counts into the{" "}
          <Link href="/score" className={hostLink}>
            /score calculator
          </Link>
          .
        </p>
      </section>

      {/* FAQ */}
      <section className="flex flex-col gap-4">
        <h2 className="font-mono text-base font-bold text-text-primary">
          ccgather and SigRank: questions
        </h2>
        <dl className="flex flex-col gap-5">
          {FAQS.map((f) => (
            <div key={f.question} className="flex flex-col gap-1.5">
              <dt className="font-semibold text-text-primary">{f.question}</dt>
              <dd className="font-sans text-sm leading-relaxed text-text-secondary">
                {f.answer}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="flex flex-wrap gap-3">
        <Link
          href="/score"
          className="rounded-lg border border-bg-border bg-bg-elevated px-4 py-2 font-mono text-xs uppercase tracking-wide text-text-primary transition-colors hover:border-gold"
        >
          Calculate your Υ Yield
        </Link>
        <Link
          href="/board/all"
          className="rounded-lg border border-bg-border bg-bg-elevated px-4 py-2 font-mono text-xs uppercase tracking-wide text-text-primary transition-colors hover:border-gold"
        >
          See the leaderboard
        </Link>
      </section>

      <section className="mt-4 border-t border-bg-border-subtle pt-6">
        <p className="font-sans text-sm text-text-muted">
          Related:{" "}
          <Link href="/vs/viberank" className={hostLink}>
            SigRank vs viberank
          </Link>
          {" · "}
          <Link href="/alternatives/ccusage-alternatives" className={hostLink}>
            ccusage Alternatives
          </Link>
          {" · "}
          <Link href="/tools/yield-calculator" className={hostLink}>
            Yield Calculator
          </Link>
        </p>
      </section>
    </div>
  );
}
