/**
 * app/guides/page.tsx — Guides index.
 *
 * Hub page listing every guide. Each child page carries FAQPage +
 * BreadcrumbList schema (some also HowTo or Article). This index adds an ItemList so AI engines
 * see the full guide set as a structured collection.
 *
 * JSON-LD: breadcrumb() + ItemList.
 */

import type { Metadata } from "next";
import Link from "next/link";
import { withOG, SITE_ORIGIN } from "@/lib/seo";
import { WaveHero } from "@/components/ui/WaveHero";
import { JsonLd } from "@/components/seo/JsonLd";
import { breadcrumb, alternativesItemList, faqPage } from "@/lib/jsonld";

export const metadata: Metadata = withOG({
  title: "Guides — AI Coding Efficiency How-Tos",
  description:
    "Guides on how to measure AI coding efficiency, improve your yield, reduce token waste, read your token cascade, track it, benchmark your workflow, compare operators, troubleshoot cache write convergence, set token usage spike alerts, choose AI tools, and understand AI ratings.",
  path: "/guides",
});

export const revalidate = 86400;

const GUIDES = [
  {
    href: "/claude-code-usage",
    title: "Claude Code Usage: Check It, Know Your Limits",
    desc: "How to check Claude Code usage with /usage, how the 5-hour and weekly limits work, and what the cost figure means. Checked against Anthropic docs.",
  },
  {
    href: "/codex-usage",
    title: "Codex Usage: Check It, Know Your Limits",
    desc: "How to check Codex usage with /status and the usage dashboard, the limits on each plan, and the credit rates. Checked against OpenAI docs.",
  },
  {
    href: "/gemini-cli-usage",
    title: "Gemini CLI Usage: Check Token Usage With /stats",
    desc: "How to check Gemini CLI token usage with /stats, what cached tokens mean, and how SigRank reads the token counts. Checked against Google's Gemini CLI docs.",
  },
  {
    href: "/guides/how-to-measure-ai-coding-efficiency",
    title: "How to Measure AI Coding Efficiency",
    desc: "Measure your AI coding efficiency using the four token pillars and the Υ Yield metric with ccusage and sigrank. A privacy-preserving, on-device workflow.",
  },
  {
    href: "/guides/how-to-improve-your-yield",
    title: "How to Improve Your AI Coding Yield",
    desc: "Seven strategies to increase your Υ Yield: better context windows, prompt caching, structured inputs, fewer re-rolls, cache reuse patterns, and more.",
  },
  {
    href: "/guides/how-to-reduce-token-waste",
    title: "How to Reduce Token Waste",
    desc: "Identify and fix the four common sources of token waste: repeated context, poor prompt caching, verbose prompts, and unnecessary re-rolls.",
  },
  {
    href: "/guides/how-to-read-your-cascade",
    title: "How to Read Your Token Cascade",
    desc: "Examine the four token pillars to diagnose your AI coding workflow. What high cache-read, high input/low output, and balanced cascades reveal.",
  },
  {
    href: "/guides/how-to-track-token-cascade",
    title: "How to Track Your Token Cascade",
    desc: "Install sigrank to automatically track the four token pillars from your local AI coding logs. Privacy-preserving, on-device, signed submissions.",
  },
  {
    href: "/guides/how-to-benchmark-ai-coding-workflow",
    title: "How to Benchmark Your AI Coding Workflow",
    desc: "Establish a baseline yield, track the four token pillars across time windows, and compare yourself against the SigRank leaderboard.",
  },
  {
    href: "/guides/how-to-compare-ai-operators",
    title: "How to Compare AI Operators",
    desc: "Use the SigRank compare tool to benchmark operators head-to-head on yield, cache hit rate, leverage, and class tier.",
  },
  {
    href: "/guides/cache-write-convergence",
    title: "Cache Write Convergence — Troubleshooting",
    desc: "When ChatGPT/Codex reports cache_write as zero, use reference operating ratios to split the combined input. Validate against real operator data.",
  },
  {
    href: "/guides/llm-token-usage-spike-alerts",
    title: "LLM Token Usage Spike Alerts: Best Practices",
    desc: "Baselines, per-session and per-day thresholds, cache hit rate drops, and how to stop runaway agent loops.",
  },
  {
    href: "/guides/best-ai-tools-2026",
    title: "Best AI Tools 2026: How to Choose",
    desc: "Pick AI tools by job, compare cost per finished task, and see what public usage telemetry can and cannot tell you.",
  },
  {
    href: "/guides/ai-rating",
    title: "AI Rating: Models, Tools and Users",
    desc: "Rating models, rating tools and rating operators are different jobs. How each works and how SigRank rates operators.",
  },
];

export default function GuidesIndex() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 py-2">
      <JsonLd
        data={[
          breadcrumb([{ name: "Guides", path: "/guides" }]),
          alternativesItemList(GUIDES.map((g) => ({ name: g.title, url: `${SITE_ORIGIN}${g.href}` })), "/guides", "SigRank Guides — All How-To Guides"),
        ]}
      />
      <JsonLd
        data={faqPage([
          {
            question: "How do I measure my AI coding efficiency?",
            answer:
              "Run `npx sigrank` in your terminal. It reads your local AI session logs, extracts the four token pillars (input, output, cache_creation, cache_read), and computes your Yield (Υ) score. No install or sign-in required. Or visit signalaf.com/score to paste your token counts manually.",
          },
          {
            question: "How do I improve my Yield score?",
            answer:
              "Seven strategies increase Yield: (1) build larger context windows, (2) use prompt caching, (3) send structured inputs, (4) reduce unnecessary re-rolls, (5) reuse cached context, (6) compress your prompts, and (7) track your cascade over time. Yield = (cache_read × output) / input² — so reuse and output are rewarded while fresh input is penalized quadratically.",
          },
          {
            question: "How do I reduce token waste?",
            answer:
              "Identify and fix the four common sources of token waste: repeated context (not using cache), poor prompt caching (not warming the cache), verbose prompts (too much fresh input), and unnecessary re-rolls (regenerating without changes). Use the Token Waste Calculator at signalaf.com/tools/token-waste-calculator to estimate your waste.",
          },
          {
            question: "How do I track my token cascade over time?",
            answer:
              "Install sigrank with `npm install -g sigrank`, then run `sigrank submit` to publish signed snapshots to the leaderboard. Each snapshot contains only four token counts (input, output, cache_creation, cache_read) — no prompts, no code, no transcripts. Track your Yield across 7d, 30d, 90d, and all-time windows.",
          },
          {
            question: "What is the cache write convergence guide?",
            answer:
              "When ChatGPT or Codex reports cache_write as zero, the cache write convergence guide shows how to use reference operating ratios to split the combined input. This is a troubleshooting guide for platforms that don't report cache_creation separately.",
          },
        ])}
      />

      <WaveHero
        eyebrow="◈ Guides"
        title="How-To Guides"
        subtitle={
          <>
            From <span className="text-gold">measuring</span> your first cascade
            to <span className="text-gold">improving</span> your yield —
            step-by-step guides for every stage of AI operator efficiency.
          </>
        }
      />

      <div className="flex flex-col gap-6">
        {GUIDES.map((g) => (
          <Link
            key={g.href}
            href={g.href}
            className="group flex flex-col gap-2 rounded-lg border border-bg-border bg-bg-surface p-5 transition-colors hover:border-gold/40"
          >
            <h2 className="font-sans text-xl font-bold text-text-primary group-hover:text-gold">
              {g.title}
            </h2>
            <p className="text-sm leading-relaxed text-text-secondary">
              {g.desc}
            </p>
          </Link>
        ))}
      </div>
    </div>
  );
}
