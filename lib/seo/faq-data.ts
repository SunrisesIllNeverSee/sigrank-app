import { SITE_ORIGIN } from "@/lib/seo";
import { SIGRANK_FAQS, SIGRANK_FAQ_GROUPS } from "@/lib/seo/page-faqs";
import type { Faq } from "@/lib/seo/page-faqs";

/** Shared by the /faq page and its Markdown twin at /faq.md. */
export const FAQS: { question: string; answer: string }[] = [
  {
    question: "Who is the best AI user?",
    answer:
      "SigRank crowns operators by Υ Yield and cascade efficiency, not volume. The top operator on the /board/all leaderboard is the current best by token cascade efficiency.",
  },
  {
    question: "How do I measure up to other AI users?",
    answer:
      "Run `npx sigrank` (or npm i -g sigrank) to read your telemetry locally, then `sigrank enroll` and `sigrank submit` to publish to the board — or paste your four token counts at /score for an instant preview. Compare your Υ Yield, class tier, and rank against other operators on the leaderboard.",
  },
  {
    question: "Is there an AI user leaderboard?",
    answer:
      "Yes — SigRank is the AI Operator Leaderboard. It ranks operators by token cascade efficiency (Υ = cache_read × output / input²), not raw token volume. See /board/all.",
  },
  {
    question: "Am I an AI power user?",
    answer:
      "SigRank classifies operators on two independent axes: build archetype (how you work) and class tier (how experienced you are). The 10 build archetypes include CONVERGENT, KINETIC, BUILDER, RECURSIVE, AMPLIFIER, INPUT-BOUND, PRIMING, CONTEXTUAL, DEEP READER, and ARCHIVIST. The 8-tier experience ladder runs from ARCH+ (deepest field experience) down to IGNITER (just starting). A power user is typically an ARCH or POWER tier operator with a compounding archetype like AMPLIFIER or CONVERGENT. Check your archetype and tier at /score.",
  },
  {
    question: "What is token cascade efficiency?",
    answer:
      "Token cascade efficiency measures how well an AI operator converts fresh input tokens into useful output, amplified by cached context reuse. The formula is Υ = (cache_read × output) / input². High yield means signal is compounding; low yield means tokens are burned.",
  },
  {
    question: "How can I use AI more efficiently?",
    answer:
      "Increase cache reuse (reuse prompts, templates, workflows), reduce fresh input (don't start from scratch each time), and maximize output per session. SigRank's self_improve tool diagnoses your cascade and suggests specific improvements.",
  },
  {
    question: "What makes someone a top AI operator?",
    answer:
      "Top operators build workflows where one unit of new input sits atop a large cached base and yields more than one unit of output. This reflects disciplined, system-level reuse, not brute-force prompting. See the class tiers on /board/all.",
  },
  {
    question: "How does tracking my tokens tell you about my skill?",
    answer:
      "Every token the AI tool burns is a decision you made. High cache reuse shows discipline — you build on prior context instead of re-explaining. Low fresh input shows restraint — you don't flood the model. High output per input shows leverage — you extract work efficiently. Your token cascade is your skill signature. The tool is the person. See /blog/the-tool-is-the-person for the full argument.",
  },
  {
    question: "How is SigRank different from token-count leaderboards?",
    answer:
      "Token and cost leaderboards (clawdboard and Tokscale among them) rank by tokens used or estimated dollars. SigRank ranks by Yield (Leverage × Velocity), which measures how much output you get per fresh input token once cached context is counted.",
  },
  {
    question: "What are ccusage alternatives?",
    answer:
      "ccusage shows your token usage and cost. SigRank scores your token efficiency. ccusage tells you how much you spent; SigRank tells you how well you spent it. Other alternatives include tokentracker.cc (desktop widgets), aiusage (local tracker), toktrack (Rust cache tracker), and a2zusage (multi-model tracker). SigRank is the only one that measures cascade efficiency and provides a public leaderboard. See /alternatives/ccusage-alternatives for the full comparison.",
  },
  {
    question: "How is SigRank different from LMSYS Arena or LiveBench?",
    answer:
      "LMSYS Arena and LiveBench benchmark AI models. SigRank benchmarks AI operators — the accounts using the models. Model leaderboards ask 'which model is best?' SigRank asks 'who uses AI best?' They measure different things: model leaderboards measure task completion accuracy; SigRank measures token cascade efficiency. See /vs/lmsys-arena for the full comparison.",
  },
  {
    question: "What are the 10 build archetypes?",
    answer:
      "SigRank classifies every operator into one of 10 build archetypes based on three ratios: leverage (cache_read / input), velocity (output / input), and construction (cache_write / cache_read). The 10 archetypes across 4 families are: Convergence (CONVERGENT), Generation (KINETIC), Reuse Depth (INPUT-BOUND, PRIMING, CONTEXTUAL, DEEP READER, ARCHIVIST), and Active Construction (BUILDER, RECURSIVE, AMPLIFIER). Your archetype describes how you work, not how much. See /wiki for the full reference.",
  },
  {
    question: "What is the experience ladder?",
    answer:
      "The experience ladder is an 8-tier qualification system separate from archetype. From deepest experience to newest: ARCH+, ARCH, POWER, BASE, SEEKER, REFINER, BEARER, IGNITER. Each tier has 3 sub-stages (I/II/III), making 24 stages total. TRANSMITTER is a temporary peak badge, not a ladder tier. Your tier is recomputed every scoring window based on accumulated token volume. See /wiki for the full reference.",
  },
];

/** The one FAQ page (owner 2026-10-28): the basics above, then the /sigrank
 *  questions in their categories. A /sigrank question already asked in the
 *  basics shows once, so the visible list and the FAQPage JSON-LD match. */
const BASICS = new Set(FAQS.map((f) => f.question));
export const ALL_FAQS = [...FAQS, ...SIGRANK_FAQS.filter((f) => !BASICS.has(f.question))];
export const FAQ_GROUPS = [
  { label: "The basics", questions: FAQS.map((f) => f.question) },
  ...SIGRANK_FAQ_GROUPS.map((g) => ({
    label: g.label,
    questions: g.questions.filter((q) => !BASICS.has(q)),
  })),
];

export const FAQ_DESCRIPTION =
  "Answers to the most common questions about AI operator performance: who is the best AI user, how to measure up, what is token cascade efficiency, and what makes a top AI operator.";

export function faqMarkdown() {
  const byQuestion = new Map(ALL_FAQS.map((faq) => [faq.question, faq]));
  const sections = FAQ_GROUPS.flatMap((group) => {
    const faqs = group.questions.map((question) => byQuestion.get(question)).filter((faq): faq is Faq => Boolean(faq));
    return faqs.length ? [`## ${group.label}\n\n${faqs.map((faq) => `### ${faq.question}\n\n${faq.answer}`).join("\n\n")}`] : [];
  });
  return `---
title: "FAQ: SigRank"
description: ${JSON.stringify(FAQ_DESCRIPTION)}
canonical: ${SITE_ORIGIN}/faq
---

# Frequently asked questions

${sections.join("\n\n")}
`;
}
