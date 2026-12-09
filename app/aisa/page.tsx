/**
 * app/aisa/page.tsx — what SignalAF built on AIsa for the AIsa Ignition Program.
 *
 * Unlisted meeting page: noindex, and deliberately absent from nav, sitemap and
 * llms/indexnow lists. Static marketing RSC. Figures come from the
 * signalaf-aisa-intel repo docs (run of 2026-12-02); nothing here is computed live.
 */

import type { Metadata } from "next";
import { withOG } from "@/lib/seo";
import { WaveHero } from "@/components/ui/WaveHero";

export const metadata: Metadata = {
  ...withOG({
    title: "SignalAF on AIsa",
    description:
      "AI-adoption intelligence outside engineering, built on AIsa for the AIsa Ignition Program: pipeline, measured results and cost, and what comes next.",
    path: "/aisa",
  }),
  robots: { index: false, follow: false },
};

const REPO_URL = "https://github.com/SunrisesIllNeverSee/signalaf-aisa-intel";

const BUILT: { h: string; b: string }[] = [
  {
    h: "The need",
    b: "SignalAF buyers are organizations putting AI into everyday work outside engineering: finance, HR, legal, commercial, operations. We found them by hand, through news and LinkedIn. That does not scale and leaves no evidence trail.",
  },
  {
    h: "The build",
    b: "signalaf-intel is an MCP server and CLI on AIsa. It finds organizations hiring AI roles outside engineering, reads their postings, and records the source and time of every field.",
  },
  {
    h: "The interface",
    b: "The MCP server has 3 tools and 1 prompt. The tools are estimate_cost (free quote), profile_org(domain) and scan_ai_adoption(budget_usd, limit).",
  },
];

const STEPS: { n: string; h: string; api: string; b: string }[] = [
  {
    n: "1",
    h: "Discover",
    api: "Apollo company search",
    b: "Filter on hiring for titles such as AI enablement, AI transformation and head of AI, at 500+ employees. Dedupe by domain.",
  },
  {
    n: "2",
    h: "Enrich",
    api: "Apollo organization enrich",
    b: "Add industry and headcount so software companies drop out.",
  },
  {
    n: "3",
    h: "Hiring signal",
    api: "Apollo job postings",
    b: "Separate AI roles from AI roles outside engineering. Dedupe repeated postings across locations.",
  },
  {
    n: "4",
    h: "Leaders",
    api: "Apollo people search",
    b: "Keep AI-transformation leader job titles only. No names, emails or contact attempts.",
  },
  {
    n: "5",
    h: "Evidence",
    api: "Brave news search",
    b: "Attach recent public coverage per organization, labeled as candidate evidence, not proof.",
  },
  {
    n: "6",
    h: "Score",
    api: "Local, deterministic",
    b: "Compute a fit score in our own code, labeled as inferred and kept apart from API-verified fields.",
  },
];

const CONTROLS: string[] = [
  "One AIsa key reaches five data APIs from two providers.",
  "Every call reserves its reference price first, and the run stops before a hard budget cap.",
  "Cost is read from AIsa's per-call cost header and matched the published reference prices.",
  "Every record lists the AIsa endpoint and UTC time for each stage.",
];

const STATS: { v: string; l: string }[] = [
  { v: "253", l: "real AIsa calls across the probe and three runs, all succeeded" },
  { v: "20", l: "non-software organizations profiled in the final run" },
  { v: "48", l: "AI roles outside engineering found in the final run" },
  { v: "$1.43", l: "final run, or $0.07 per organization" },
  { v: "$3.65", l: "cumulative spend across all 253 calls, up to and including the final run" },
  { v: "12", l: "unit tests passing" },
];

const WIDER: { v: string; l: string }[] = [
  { v: "124", l: "non-software organizations profiled" },
  { v: "101", l: "of them hiring AI roles outside engineering" },
  { v: "231", l: "distinct AI roles outside engineering" },
  { v: "613", l: "AIsa calls, all succeeded" },
  { v: "$9.32", l: "spend for this scan" },
  { v: "142 s", l: "run time, 8 parallel workers under a hard budget cap" },
];

const WIDER_FINDINGS: string[] = [
  "In financial services, risk, governance and security roles lead (15), ahead of strategy (13).",
  "Consultancies hire to sell AI transformation (19 strategy roles).",
  "All 11 consumer and retail organizations are hiring. Customer service accounts for only 3 of 231 roles.",
];

const COSTS: [string, string, string, string][] = [
  ["Apollo company search", "4", "$0.01975", "$0.079"],
  ["Apollo organization enrich", "31", "$0.01975", "$0.612"],
  ["Apollo job postings", "20", "$0.01975", "$0.395"],
  ["Apollo people search", "20", "$0.012", "$0.240"],
  ["Brave news search", "20", "$0.005", "$0.100"],
];

const ORGS =
  "Deloitte, HSBC, Sanofi, Pfizer, PepsiCo, JPMorganChase, The New York Times, Emirates and others";

const ROLES: [string, string][] = [
  ["AI Monitoring & Governance Manager", "HSBC"],
  ["Administrative Assistant, AI Acceleration", "Pfizer"],
  ["Manager, AI Strategy & Enablement", "The New York Times"],
  ["Patient Agentic Analytics", "Sanofi"],
];

const LEARNED: string[] = [
  "Company search does not return industry or headcount. We ran without enrichment, saw the gap, and added it. Enrichment was 43% of spend.",
  "The same job is often posted in many locations. We dedupe titles, or the counts inflate.",
  "Name-plus-AI news matching is noisy, so news stays candidate evidence.",
];

const NEXT: { p: string; h: string; b: string }[] = [
  {
    p: "Phase 1",
    h: "Weekly AI-adoption scan",
    b: "Find new organizations hiring AI roles outside engineering, plus changes in roles and leaders. Re-scan only the deltas.",
  },
  {
    p: "Phase 2",
    h: "GEO visibility monitor",
    b: "Track whether SignalAF and SigRank are named in AI answers and search results for category queries, using DataForSEO SERP and AI summary.",
  },
  {
    p: "Phase 3",
    h: "Benchmark context",
    b: "Put public AI usage signals for each top-tier organization next to SigRank operator data.",
  },
  {
    p: "Phase 4",
    h: "Agent-run through AIsa MCP",
    b: "Run the same workflow inside Claude so an operator can ask who started hiring AI enablement roles this week.",
  },
];

const FEEDBACK: string[] = [
  "Industry and headcount filters inside company search, to avoid paying to enrich organizations that are later discarded.",
  "A unified schema for job postings and people, so the classifier does not depend on Apollo field names.",
  "A usage API next to the per-call cost header, for reconciliation without the console.",
];

const H2 = "font-mono text-xl font-bold text-text-primary";
const CARD = "rounded-lg border border-bg-border bg-bg-surface p-5";
const BODY = "font-sans text-sm leading-relaxed text-text-secondary";

export default function AisaPage() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-12">
      <WaveHero
        eyebrow="◈ SignalAF × AIsa"
        title="AI Adoption Outside Engineering"
        subtitle="What SignalAF built on AIsa for the AIsa Ignition Program. Figures are from runs on 2026-12-02."
      />

      <section className="mt-10 grid gap-4 sm:grid-cols-3">
        {BUILT.map((c) => (
          <div key={c.h} className={`flex flex-col gap-2 ${CARD}`}>
            <h3 className="font-mono text-sm font-bold text-text-primary">{c.h}</h3>
            <p className={BODY}>{c.b}</p>
          </div>
        ))}
      </section>

      <section className="mt-10">
        <h2 className={H2}>How it works</h2>
        <p className={`mt-3 ${BODY}`}>
          One AIsa key, five data APIs from two providers, chained into one pipeline.
        </p>
        <ol className="mt-4 grid gap-3 sm:grid-cols-2">
          {STEPS.map((s) => (
            <li key={s.n} className={CARD}>
              <p className="font-mono text-xs uppercase tracking-[0.18em] text-gold">
                Step {s.n} · {s.api}
              </p>
              <h3 className="mt-2 font-mono text-sm font-bold text-text-primary">{s.h}</h3>
              <p className={`mt-2 ${BODY}`}>{s.b}</p>
            </li>
          ))}
        </ol>
        <ul className={`mt-4 list-disc space-y-1 pl-5 ${BODY}`}>
          {CONTROLS.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      </section>

      <section className="mt-10">
        <h2 className={H2}>Results and cost</h2>
        <p className={`mt-3 ${BODY}`}>
          Measured on 2026-12-02. Amounts are billed cost read from AIsa&apos;s cost
          header. Total spend across all runs is $19.90 of the $20 credit.
        </p>
        <h3 className="mt-6 font-mono text-sm font-bold text-text-primary">
          Final run of 20 organizations, 2026-12-02
        </h3>
        <dl className="mt-4 grid gap-3 sm:grid-cols-3">
          {STATS.map((s) => (
            <div key={s.l} className={CARD}>
              <dt className="font-mono text-2xl font-bold text-gold">{s.v}</dt>
              <dd className={`mt-1 ${BODY}`}>{s.l}</dd>
            </div>
          ))}
        </dl>

        <h3 className="mt-8 font-mono text-sm font-bold text-text-primary">
          Final run by endpoint, 2026-12-02: 95 calls, $1.426
        </h3>
        <div className="mt-3 overflow-x-auto rounded-lg border border-bg-border bg-bg-surface">
          <table className="w-full text-left font-sans text-sm text-text-secondary">
            <caption className="sr-only">
              Final run of 2026-12-02 by AIsa endpoint: calls, unit price and spend
            </caption>
            <thead className="font-mono text-xs uppercase tracking-wide text-text-primary">
              <tr>
                <th scope="col" className="px-4 py-3">AIsa endpoint</th>
                <th scope="col" className="px-4 py-3 text-right">Calls</th>
                <th scope="col" className="px-4 py-3 text-right">Unit price</th>
                <th scope="col" className="px-4 py-3 text-right">Spend</th>
              </tr>
            </thead>
            <tbody>
              {COSTS.map(([e, c, u, s]) => (
                <tr key={e} className="border-t border-bg-border">
                  <td className="px-4 py-2">{e}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{c}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{u}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{s}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={`mt-3 ${BODY}`}>
          In the final run that is $0.030 per AI role outside engineering found. A weekly scan of 100
          organizations would cost about $7, or about $30 a month. That figure is a
          projection, not a measurement.
        </p>

        <h3 className="mt-8 font-mono text-sm font-bold text-text-primary">
          Going wider: the mid-market scan, 2026-12-02
        </h3>
        <p className={`mt-2 ${BODY}`}>
          We then ran the pipeline from 16 AI job-title searches across mid-market
          organizations (200 to 10,000 staff) and profiled 124 non-software
          organizations.
        </p>
        <dl className="mt-3 grid gap-3 sm:grid-cols-3">
          {WIDER.map((s) => (
            <div key={s.l} className={CARD}>
              <dt className="font-mono text-2xl font-bold text-gold">{s.v}</dt>
              <dd className={`mt-1 ${BODY}`}>{s.l}</dd>
            </div>
          ))}
        </dl>
        <ul className={`mt-3 list-disc space-y-1 pl-5 ${BODY}`}>
          {WIDER_FINDINGS.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>

        <h3 className="mt-8 font-mono text-sm font-bold text-text-primary">
          Who was profiled in the final run
        </h3>
        <p className={`mt-2 ${BODY}`}>
          The 20 organizations include {ORGS}. Example roles found:
        </p>
        <ul className={`mt-2 list-disc space-y-1 pl-5 ${BODY}`}>
          {ROLES.map(([r, o]) => (
            <li key={r}>
              <span className="text-text-primary">{r}</span>, {o}
            </li>
          ))}
        </ul>

        <h3 className="mt-8 font-mono text-sm font-bold text-text-primary">
          What we learned
        </h3>
        <ul className={`mt-2 list-disc space-y-1 pl-5 ${BODY}`}>
          {LEARNED.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <p className={`mt-3 ${BODY}`}>
          Before the final run, two organizations were spot-checked against raw
          responses. That surfaced a duplicate-posting bug, which we fixed under a test.
        </p>
      </section>

      <section className="mt-10">
        <h2 className={H2}>What&apos;s next</h2>
        <p className={`mt-3 ${BODY}`}>
          Projections only. No usage commitments are implied.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {NEXT.map((n) => (
            <div key={n.p} className={CARD}>
              <p className="font-mono text-xs uppercase tracking-[0.18em] text-gold">{n.p}</p>
              <h3 className="mt-2 font-mono text-sm font-bold text-text-primary">{n.h}</h3>
              <p className={`mt-2 ${BODY}`}>{n.b}</p>
            </div>
          ))}
        </div>
        <h3 className="mt-8 font-mono text-sm font-bold text-text-primary">
          Feedback for AIsa
        </h3>
        <ul className={`mt-2 list-disc space-y-1 pl-5 ${BODY}`}>
          {FEEDBACK.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      </section>

      <section className="mt-10">
        <h2 className={H2}>Code</h2>
        <p className={`mt-3 ${BODY}`}>
          Read the public repository, including the pipeline, the budget ledger and the
          tests.
        </p>
        <p className="mt-3 font-sans text-sm">
          <a
            href={REPO_URL}
            className="text-gold underline underline-offset-2 hover:text-text-primary"
            target="_blank"
            rel="noopener noreferrer"
          >
            github.com/SunrisesIllNeverSee/signalaf-aisa-intel
          </a>
        </p>
      </section>
    </div>
  );
}
