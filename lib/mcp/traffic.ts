type Surface = "chatgpt" | "claude" | "codex" | "other" | "unknown";

const PROBE =
  /probe|sentinel|scan|monitor|uptime|health|liveness|census|crawl|collector|harvest|index|catalog|registry|bench|trust|watch|archive|tripwire|glama|mcpyp-incremental|trimtabverifier|mcpbeat|centinela|agent-tools\.cloud|rugpull|reliability-bureau|acton-skill|\bcheck|bot\b|bot\/|spike|drift|audit|hubspot|beat/i;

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

/** Tool names that only scanners and registry monitors call on purpose (unanchored; "authprobe" and "__..nonexistent..__" names are covered by the two words). */
const PROBE_TOOL = /nonexistent|probe/i;

/**
 * Tight, explicit scanner markers for a raw user-agent. The broad PROBE regex
 * (index/check/health/trust/registry/...) is only safe on client names, because
 * real clients can carry those words in their UA string.
 */
const SCANNER_UA =
  /probe|scanner|sentinel|uptime|monitor|crawler|mcp-index|glama|mcpbeat|mcpyp-incremental|trimtabverifier|centinela|agent-tools\.cloud|rugpull|reliability-bureau|acton-skill|bot\b|bot\//i;

/**
 * Probe test for the observability record: broad PROBE on client_name only,
 * tight SCANNER_UA on the user-agent, plus probe-named tools. UA still feeds
 * mcpSurface.
 */
export function isProbeRequest(
  clientName: string,
  userAgent: string,
  toolName: string,
): boolean {
  return PROBE.test(clientName) || SCANNER_UA.test(userAgent) || PROBE_TOOL.test(toolName);
}

/** Positive probe evidence only; an unknown tool can be a real client mistake. */
export function isProbeCall(
  clientName: string,
  userAgent: string,
  toolName: string,
): boolean {
  return mcpTraffic(clientName, userAgent) === "probe" || PROBE_TOOL.test(toolName);
}
