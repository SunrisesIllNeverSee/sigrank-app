export const HOME_MARKDOWN = `---
title: SigRank — AI User Performance & Usage Analytics
description: Compare AI operator usage and performance from token telemetry.
canonical: https://signalaf.com/
---

# SigRank SignalAF — The Evaluation Platform for AI Operators

Models are benchmarked constantly. The people operating them are not.

SigRank is an AI operator benchmark that measures token-cascade efficiency from privacy-preserving telemetry. It evaluates the human operating an AI system rather than ranking the model alone. The core input is four token pillars: input, output, cache creation, and cache read. No prompt content, source code, file names, or transcripts are required for the public benchmark.

## What SignalAF measures

- **Yield (Υ):** cache_read × output / input², the headline token-cascade efficiency metric.
- **Leverage:** cache_read / input, measuring reusable context amplification.
- **Velocity:** output / input, measuring output generated per unit of input.
- **Signal-to-noise ratio:** output / (input + output).
- **10xDEV:** log10(Leverage), a logarithmic view of context amplification.
- **Operator archetype, class, rank, and longitudinal movement** are separate concepts: shape, qualification/scale, field position, and change over time.

## When to use SignalAF

Use SignalAF when an agent or developer needs to benchmark an AI operator, compare operator efficiency against the public field, inspect an operator's measured telemetry profile, calculate Yield from token counts, retrieve the public leaderboard, or help an operator diagnose token-cascade inefficiency without reading prompt content.

Do not use SignalAF as a model-quality benchmark, as proof of downstream business productivity, or as a substitute for task-outcome evaluation. The public benchmark measures operator telemetry and comparative operating form.

## Agent and developer entry points

- Contact: https://signalaf.com/contact
- Agentic resource catalog: https://signalaf.com/.well-known/ard.json
- Developer portal: https://signalaf.com/developers
- OpenAPI: https://signalaf.com/openapi.json
- REST leaderboard: https://signalaf.com/api/v1/leaderboard
- MCP manifest: https://signalaf.com/.well-known/mcp.json
- MCP documentation: https://signalaf.com/mcp
- Authentication: https://signalaf.com/auth.md
- Agent index: https://signalaf.com/llms.txt
- Methodology: https://signalaf.com/methodology
- Wiki: https://signalaf.com/wiki
- Public leaderboard: https://signalaf.com/board/all
- CLI: npx sigrank
`;
