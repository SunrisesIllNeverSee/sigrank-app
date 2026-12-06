/**
 * lib/mcp/prompts/index.ts — SigRank MCP prompt definitions and generator.
 *
 * Extracted from app/api/mcp/route.ts as Phase 2 of the MCP structural
 * renovation. Contains the prompt definitions and the getPrompt handler
 * that returns prompt messages by name.
 */

export const PROMPTS = [
  {
    name: "benchmark-my-operator",
    title: "Benchmark My AI Operator",
    description: "Compute your cascade metrics, compare against the live field, and get a one-line interpretation of where you stand.",
    arguments: [
      { name: "input", description: "Total input tokens", required: true },
      { name: "output", description: "Total output tokens", required: true },
      { name: "cache_read", description: "Cache-read tokens", required: true },
      { name: "cache_write", description: "Cache-write tokens", required: true },
      { name: "window", description: "Time window (7d, 30d, 90d, all_time)", required: false },
    ],
  },
  {
    name: "how-do-i-reach-top-10",
    title: "How Do I Reach Top 10%?",
    description: "Counterfactual analysis — finds the smallest pillar change needed to reach a target percentile.",
    arguments: [
      { name: "input", description: "Current input tokens", required: true },
      { name: "output", description: "Current output tokens", required: true },
      { name: "cache_read", description: "Current cache-read tokens", required: true },
      { name: "cache_write", description: "Current cache-write tokens", required: true },
      { name: "target_percentile", description: "Target percentile (0-100, e.g. 90 for top 10%)", required: true },
    ],
  },
  {
    name: "explain-my-signature",
    title: "Explain My Operating Signature",
    description: "Computes your operating archetype, dominant trait, and finds comparable operators on the live board.",
    arguments: [
      { name: "input", description: "Total input tokens", required: true },
      { name: "output", description: "Total output tokens", required: true },
      { name: "cache_read", description: "Cache-read tokens", required: true },
      { name: "cache_write", description: "Cache-write tokens", required: true },
    ],
  },
  {
    name: "diagnose-inefficiency",
    title: "Diagnose My Inefficiency",
    description: "Identifies efficiency leaks in your token cascade with severity, findings, and estimated yield impact per fix.",
    arguments: [
      { name: "input", description: "Total input tokens", required: true },
      { name: "output", description: "Total output tokens", required: true },
      { name: "cache_read", description: "Cache-read tokens", required: true },
      { name: "cache_write", description: "Cache-write tokens", required: true },
    ],
  },
  {
    name: "field-anomaly-report",
    title: "Field Anomaly Report",
    description: "Scans the live leaderboard for unusual patterns — no input required.",
    arguments: [
      { name: "window", description: "Time window (7d, 30d, 90d, all_time)", required: false },
    ],
  },
  {
    name: "measure-yourself",
    title: "Measure Yourself",
    description: "Guides an agent to measure itself with its own four token counts using the stateless rank_paste, benchmark_me and rank_windows tools. No install, enrollment or telemetry; nothing is stored.",
    arguments: [
      { name: "input", description: "Your input tokens, or \"unknown\"", required: false },
      { name: "output", description: "Your output tokens, or \"unknown\"", required: false },
      { name: "cache_read", description: "Your cache-read tokens, or \"unknown\"", required: false },
      { name: "cache_write", description: "Your cache-write tokens, or \"unknown\"", required: false },
      { name: "source", description: "Where the numbers came from (for example the API usage fields of your harness)", required: false },
    ],
  },
];

function measureYourselfText(promptArgs: Record<string, string | number>): string {
  // Only a finite, non-negative number counts as known; null, blank and
  // non-numeric values are reported as unknown.
  const v = (key: string) => {
    const raw = promptArgs[key];
    if (raw === undefined || raw === null) return "unknown";
    const t = String(raw).trim();
    if (t === "" || !Number.isFinite(Number(t)) || Number(t) < 0) return "unknown";
    return t;
  };
  const sourceRaw = promptArgs.source;
  const source = typeof sourceRaw === "string" && sourceRaw.trim() ? sourceRaw.trim() : "unknown";
  return [
    "Measure yourself with your own token counts. Use only the stateless SigRank tools rank_paste, benchmark_me and rank_windows.",
    "",
    "Your four counts so far:",
    `  input: ${v("input")}`,
    `  output: ${v("output")}`,
    `  cache_read: ${v("cache_read")}`,
    `  cache_write: ${v("cache_write")}`,
    `  source: ${source}`,
    "",
    "Where to find the numbers: your harness or API usage fields. Most model APIs return input, output, cache-read and cache-write token counts with each response; sum them over the window you want to measure. Use your own counts, not an estimate of someone else's.",
    "",
    "Rules:",
    "1. Declare the source of every number (for example \"API usage fields, summed over this session\"). If you estimated a number, say so.",
    "2. If input or output is unknown, stop and report that the metrics cannot be computed. Do not guess them. If your harness does not expose cache read or cache write, pass 0 for those two, declare their source as \"not reported by harness\", and note that Leverage, Yield and other cache-dependent metrics are then not meaningful.",
    "3. No install, no device enrollment and no telemetry is needed. These tools are stateless: nothing you send is stored and nothing is submitted to the board.",
    "",
    "Steps:",
    "1. Once input and output are known (with cache counts as described in rule 2), call rank_paste with the four counts to get your Υ Yield, SNR, Leverage, Velocity and 10xDEV.",
    "2. Call benchmark_me with the same four counts to compare against the live field. If it reports insufficient_field, your personal metrics are still valid; only the field comparison is unavailable.",
    "3. If you have counts for more than one window, call rank_windows (windows 7d, 30d, 90d, all) and compare the windows.",
    "",
    "Report back with a short table of metric, value and source. For each metric, add one line on its limitations: for example, Yield and Leverage depend on cache behaviour and on how your harness reports cache tokens, SNR and Velocity depend on how much of your work is output, and 10xDEV is relative to a reference. These metrics describe observable token structure, not intelligence, productivity or quality of work.",
  ].join("\n");
}

/**
 * Get a prompt by name. Returns the prompt messages for a valid name, or null
 * if the name is unknown (the caller should return an appropriate JSON-RPC
 * error).
 */
export function getPrompt(
  name: string,
  promptArgs: Record<string, string | number>,
): { messages: Array<{ role: string; content: { type: string; text: string } }> } | null {
  const prompts: Record<string, { messages: Array<{ role: string; content: { type: string; text: string } }> }> = {
    "benchmark-my-operator": {
      messages: [{
        role: "user",
        content: { type: "text", text: `I have an AI operator with these token counts:\n  input: ${promptArgs.input || "?"}\n  output: ${promptArgs.output || "?"}\n  cache_read: ${promptArgs.cache_read || "?"}\n  cache_write: ${promptArgs.cache_write || "?"}\n\nUse the benchmark_me tool to compute my cascade metrics, compare me against the live field, and tell me:\n1. My percentile and estimated rank\n2. My strongest and weakest metric vs the field median\n3. What that means in plain English\n\nThen use the operator_signature tool to tell me my operating archetype and dominant trait.` },
      }],
    },
    "how-do-i-reach-top-10": {
      messages: [{
        role: "user",
        content: { type: "text", text: `My current token counts:\n  input: ${promptArgs.input || "?"}\n  output: ${promptArgs.output || "?"}\n  cache_read: ${promptArgs.cache_read || "?"}\n  cache_write: ${promptArgs.cache_write || "?"}\n\nI want to reach the ${promptArgs.target_percentile || 90}th percentile. Use the rank_if tool to find the smallest pillar change that would get me there. Tell me:\n1. My current rank and percentile\n2. The best path to reach the target\n3. What the simulated rank would be after the change` },
      }],
    },
    "explain-my-signature": {
      messages: [{
        role: "user",
        content: { type: "text", text: `My token counts:\n  input: ${promptArgs.input || "?"}\n  output: ${promptArgs.output || "?"}\n  cache_read: ${promptArgs.cache_read || "?"}\n  cache_write: ${promptArgs.cache_write || "?"}\n\nUse the operator_signature tool to compute my operating signature. Then use who_operates_like_me to find operators with similar signatures. Tell me:\n1. My archetype and dominant trait\n2. Who operates like me\n3. Where they outperform me` },
      }],
    },
    "diagnose-inefficiency": {
      messages: [{
        role: "user",
        content: { type: "text", text: `My token counts:\n  input: ${promptArgs.input || "?"}\n  output: ${promptArgs.output || "?"}\n  cache_read: ${promptArgs.cache_read || "?"}\n  cache_write: ${promptArgs.cache_write || "?"}\n\nUse the diagnose_cascade tool to identify efficiency leaks in my token cascade. Then use suggest_improvements to rank potential fixes by yield impact. Tell me:\n1. My most severe inefficiency\n2. The top 3 recommended fixes\n3. The estimated yield improvement for each` },
      }],
    },
    "field-anomaly-report": {
      messages: [{
        role: "user",
        content: { type: "text", text: `Use the field_anomaly tool to scan the live leaderboard for unusual patterns. Then summarize the most interesting anomalies in plain English — who is doing something unusual, what they're doing, and why it matters.` },
      }],
    },
    "measure-yourself": {
      messages: [{
        role: "user",
        content: { type: "text", text: measureYourselfText(promptArgs) },
      }],
    },
  };

  return prompts[name] ?? null;
}
