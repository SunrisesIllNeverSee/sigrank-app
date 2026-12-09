import { SITE_ORIGIN } from "@/lib/seo";

/** Shared by the /compare page and its Markdown twin at /compare.md. */
export const COMPARE_DESCRIPTION =
  "Head-to-head operator comparison across the cascade layer — Υ Yield, SNR, Leverage, Velocity, 10xDEV & blended cost — with a shape radar.";

/** Single source for the FAQPage JSON-LD and the visible FAQ section. */
export const COMPARE_FAQS = [
  {
    question: "How do I compare two AI operators on SigRank?",
    answer:
      "Visit signalaf.com/compare and select two operators using the dropdown selectors. The comparison shows Yield (Υ), SNR, Leverage, Velocity, 10xDEV, and blended cost side by side, plus each operator's own raw and metric radars and a shared Yield-over-time chart. You can share the comparison via URL.",
  },
  {
    question: "What metrics does the SigRank comparison show?",
    answer:
      "The head-to-head comparison shows six cascade metrics: Yield (Υ = cache_read × output / input²), SNR (signal-to-noise ratio), Leverage (cache reuse efficiency), Velocity (output per token), 10xDEV (log-normalized value above replacement), and blended cost ($/1M tokens). Individual raw and metric radar charts describe each live operator, with their recorded Yield history beneath.",
  },
  {
    question: "Can I compare myself against another AI operator?",
    answer:
      "Yes. If you are enrolled on SigRank, the Compare Against Me feature lets you select yourself as one of the comparison operands. You can compare your cascade metrics against any other operator on the leaderboard to see exactly where and why you differ.",
  },
];

export const COMPARE_USAGE = [
  "Open the page and choose two operators with the selectors (Operator A and Operator B). Without a choice it shows a daily-rotating pair of live operators.",
  "Link a specific pair with the a and b query parameters, for example /compare?a=CODENAME_A&b=CODENAME_B. The URL is shareable.",
  "If you are enrolled on SigRank, Compare Against Me lets you set yourself as one of the two operands.",
];

export function compareMarkdown() {
  return `---
title: "Compare AI Operators"
description: ${JSON.stringify(COMPARE_DESCRIPTION)}
canonical: ${SITE_ORIGIN}/compare
---

# Compare AI operators

${COMPARE_DESCRIPTION}

${SITE_ORIGIN}/compare is an interactive page: the operators on screen are chosen live from the public leaderboard, so this Markdown describes how it works rather than any one pair.

## How to use it

${COMPARE_USAGE.map((line) => `- ${line}`).join("\n")}

## For agents and API clients

- MCP: the \`compare_to_field\` tool returns a YOU vs FIELD vs TOP 10% vs TOP 1% table for yield, leverage, velocity and SNR, from four token pillars or a codename. Remote server: ${SITE_ORIGIN}/api/mcp (setup at ${SITE_ORIGIN}/mcp).
- REST: public reads are listed in the developer guide, ${SITE_ORIGIN}/developers (Markdown: ${SITE_ORIGIN}/developers.md).
- Live rankings: ${SITE_ORIGIN}/board/all.

## Questions

${COMPARE_FAQS.map((faq) => `### ${faq.question}\n\n${faq.answer}`).join("\n\n")}
`;
}
