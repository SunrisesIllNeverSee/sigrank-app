---
name: signalaf-reference
description: Search and cite public SignalAF documentation for SigRank token metrics, formulas, portable standard, methodology, platforms and class taxonomy. Use for integration and metric-definition questions.
---

Use the SignalAF documentation MCP at https://signalaf.com/api/docs/mcp when available. Call `search_documentation` with a short question, then `read_documentation` with the exact returned `sigrank://` URI for the full reference. Resources are the maintained public reference texts; search uses lexical matching and does not generate answers.

Without MCP, retrieve https://signalaf.com/docs/feed.json and inspect the matching `DataFeedItem.item` fields. Cite the item URL and distinguish the portable SigRank core from optional SignalAF reference extensions. Do not infer undisclosed weights or convert reference extensions into compatibility requirements.

For an integration smoke test, GET https://signalaf.com/api/sandbox/reference. The fixed fixture is labelled synthetic and returns invented token counts with core metrics. It creates no account, leaderboard entry or submission. Expected Yield is 16, Leverage 8 and Velocity 2. Keep the synthetic label when showing the example.

For HTTP search, POST https://signalaf.com/ask with JSON `{"query":{"text":"yield formula"},"prefer":{"mode":"list","streaming":false},"meta":{"version":"0.55"}}`. Set `prefer.streaming` to true for SSE `start`, `result` and `complete` events. Only list retrieval is supported. `query.site` may be `signalaf.com` or a signalaf.com URL whose path narrows the search (for example `https://signalaf.com/contact`); any other site returns `UNSUPPORTED_FILTER`. On `NO_RESULTS`, shorten the question or read the feed; generated summaries are unavailable.

Use https://signalaf.com/api/mcp for live public product data, https://signalaf.com/api/exchange/mcp for Contribution Exchange, and https://signalaf.com/auth.md for credential requirements. This reference package grants no permission for account changes or submissions.
