type Surface = "chatgpt" | "claude" | "codex" | "other" | "unknown";

const PROBE =
  /probe|sentinel|scan|monitor|uptime|health|liveness|census|crawl|collector|harvest|index|catalog|registry|bench|trust|watch|archive|tripwire|glama|mcpyp-incremental|trimtabverifier|mcpbeat|centinela|agent-tools\.cloud|rugpull|reliability-bureau|acton-skill|\bcheck|bot\b|bot\/|spike/i;

const CHATGPT = /openai-mcp|chatgpt|openai/i;
const CLAUDE = /claude-ai|claude-user|claude-code|claude desktop|claude-desktop|anthropic/i;
const CODEX = /codex-mcp-client|codex[-_ ]cli|^codex$/i;

export function mcpSurface(clientName: string, userAgent: string): Surface {
  const seen = `${clientName} ${userAgent}`;
  if (!seen.trim()) return "unknown";
  if (CODEX.test(clientName) || CODEX.test(userAgent)) return "codex";
  if (CHATGPT.test(seen)) return "chatgpt";
  if (CLAUDE.test(seen)) return "claude";
  return "other";
}

export function mcpTraffic(clientName: string, userAgent: string): "probe" | "client" {
  return PROBE.test(`${clientName} ${userAgent}`) ? "probe" : "client";
}

/** Explicit sentinel names, not arbitrary unknown tools. */
const PROBE_TOOL = /^__.*(?:nonexistent|probe).*__$/i;

/** Positive probe evidence only; an unknown tool can be a real client mistake. */
export function isProbeCall(
  clientName: string,
  userAgent: string,
  toolName: string,
): boolean {
  return mcpTraffic(clientName, userAgent) === "probe" || PROBE_TOOL.test(toolName);
}
