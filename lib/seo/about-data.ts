import { SITE_ORIGIN } from "@/lib/seo";
import { ABOUT_MORE_FAQS } from "@/lib/seo/page-faqs";

/** Shared by the /about page and its Markdown twin at /about.md. */
export const ABOUT_DESCRIPTION =
  "SigRank is a privacy-preserving leaderboard that scores AI operators on token-telemetry metrics computed locally \u2014 token counts, never prompt content.";

export const ABOUT_LEDE_MAIN =
  "SignalAF (not Signal Messenger) is the web platform for SigRank, an AI operator evaluation leaderboard. SigRank ranks the operator, not the model, by who gets the most signal per token (cascade yield, leverage, 10×DEV) across every platform on one leaderboard.";
export const ABOUT_LEDE_TAIL = "Volume alone is noise. Yield is signal.";
const ABOUT_LEDE = `${ABOUT_LEDE_MAIN} ${ABOUT_LEDE_TAIL}`;

export const PILLARS: { h: string; b: string }[] = [
  {
    h: "Token telemetry only",
    b: "The local agent reads token counts and content lengths — never the words of your prompts. Only the resulting numeric scores ever leave your device.",
  },
  {
    h: "Platform-neutral",
    b: "Whether you run Claude, ChatGPT, Gemini, Pi, or multi, there is one canonical metric stack and one ranking, regardless of which model you drive.",
  },
  {
    h: "Operator-owned",
    b: "You stay anonymous behind a codename and sign up when you want in; the score is yours, computed from your own telemetry.",
  },
];

export const ABOUT_CORE_FAQS: { question: string; answer: string }[] = [
  {
    question: "Who is the best AI user?",
    answer:
      "The operator with the highest Yield (Υ) score on the leaderboard. Yield measures token-cascade efficiency: Υ = cache_read × output / input².",
  },
  {
    question: "How can I tell if I'm good at using AI?",
    answer:
      "Run npx sigrank to measure your Yield (Υ) score, or use the score calculator to paste your stats without installing anything.",
  },
  {
    question: "How do you quantify an AI user?",
    answer:
      "SigRank uses four token pillars: cache_read (reused context), cache_write (new context stored), input (tokens sent), and output (tokens produced), and Yield (Υ = cache_read × output / input²) combines them into one number. Only the counts leave your machine — never prompt content.",
  },
  {
    question: "What makes someone good at using AI?",
    answer:
      "Strong operators show high cache hit rates (reusing context), a high velocity (more output per input), and high leverage (cached context amplification). SigRank measures this objectively from token telemetry, not from time spent or subjective quality.",
  },
  {
    question: "Is there a user-based AI leaderboard?",
    answer:
      "Yes, SigRank is one. Instead of ranking AI models (like LMSYS Chatbot Arena), it ranks the accounts that use AI tools by token-cascade efficiency. Each operator runs a local scanner that submits signed token counts. No prompt content is shared.",
  },
  {
    question: "How is SigRank different from LMSYS Chatbot Arena?",
    answer:
      "LMSYS ranks AI models by human voting, while SigRank ranks AI operators by objective token-cascade efficiency. LMSYS answers “which model is best?” and SigRank answers “who is the best AI user?”",
  },
  {
    question: "How do you score an AI user?",
    answer:
      "SigRank scores with Yield (Υ = cache_read × output / input²), computed from four token pillars read locally by the sigrank CLI. Each operator gets a yield score and a class tier (IGNITER through ARCH+). TRANSMITTER is a separate peak badge, not a tier. See the class checker for the tier mapping.",
  },
  {
    question: "What is a good yield score?",
    answer:
      "Yield is unbounded and relative — benchmark against the live leaderboard. Rough bands: below 0.5 is low, 0.5–2 is moderate, 2–10 is high, and 10+ is very high. Class tier is separate — it is based on total tokens, not yield (see the class checker). Run npx sigrank and compare your score on the leaderboard.",
  },
];

export function aboutMarkdown() {
  return `---
title: "About SigRank"
description: ${JSON.stringify(ABOUT_DESCRIPTION)}
canonical: ${SITE_ORIGIN}/about
---

# About SigRank

${ABOUT_LEDE}

## Principles

${PILLARS.map((pillar) => `- **${pillar.h}.** ${pillar.b}`).join("\n")}

## Questions

${[...ABOUT_CORE_FAQS, ...ABOUT_MORE_FAQS].map((faq) => `### ${faq.question}\n\n${faq.answer}`).join("\n\n")}

## Related

- Leaderboard: ${SITE_ORIGIN}/board/all
- Methodology: ${SITE_ORIGIN}/methodology
- Contact: ${SITE_ORIGIN}/contact
`;
}
