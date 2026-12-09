import { SITE_ORIGIN } from "@/lib/seo";
import { freeFeatures, earlyTiers, PRICING_SUMMARY } from "@/lib/seo/pricing-data";

function pricingMarkdown() {
  return `---
title: SignalAF Pricing: Free During Build Stage
description: ${PRICING_SUMMARY}
canonical: ${SITE_ORIGIN}/pricing
---

# SignalAF pricing: free during the build stage

${PRICING_SUMMARY} No credit card, no trial, no freemium gates.

## What is free now

${freeFeatures.map(([title, path, description]) => `- [${title}](${new URL(path, SITE_ORIGIN)}): ${description}`).join("\n")}

## Early operator perks

The first 1,000 operators get permanent free access. Specific perks are being finalized, but your signup position is locked the moment you join.

| Signup # | Tier |
| --- | --- |
${earlyTiers.map((t) => `| ${t.range} | ${t.label} |`).join("\n")}

## Premium and support

Premium operator insights and cascade reports are available via x402 USDC micropayments. Optional build support is available at ${SITE_ORIGIN}/upgrade. These fund ongoing development and data collection.

## Developer resources

API documentation, OpenAPI spec, authentication, MCP setup, and CLI quickstart are at ${SITE_ORIGIN}/developers.
`;
}

export function GET() {
  return new Response(pricingMarkdown(), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      Link: '</pricing>; rel="canonical"',
    },
  });
}
