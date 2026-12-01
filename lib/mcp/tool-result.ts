import type { McpResult } from "@/lib/exchange/mcp-observability";

const TOOL_OUTCOMES = new Set([
  "signals_found", "signals_empty", "signal_found", "attempt_found", "participation_guidance",
  "auth_error", "auth_required", "concurrent_limit_exceeded", "conflict", "created",
  "delegated", "error", "evaluated", "forbidden", "idempotent_replay", "invalid",
  "limit_exceeded", "no_verification", "not_accepting", "not_allowed", "not_found",
  "not_verified", "payload_too_large", "qualification_consumption_failed",
  "qualification_required", "rejected", "self_hosted", "server_error", "submitted",
  "unavailable", "unsupported_media_type", "rate_limited",
]);

export function bucketToolOutcome(value: unknown): string | undefined {
  return typeof value === "string" && TOOL_OUTCOMES.has(value) ? value : undefined;
}

/** Observe protocol status separately from the structured business outcome. */
export function classifyMcpToolResult(result: unknown): {
  result: McpResult; error_code?: string; tool_outcome?: string;
} {
  const r = result && typeof result === "object" ? result as {
    isError?: boolean; content?: Array<{ type?: string; text?: string }>;
  } : {};
  const failed = r.isError === true;
  let data: Record<string, unknown> = {};
  const content = r.content?.[0];
  if (content?.type === "text" && typeof content.text === "string" && content.text.length <= 65536) {
    try {
      const parsed: unknown = JSON.parse(content.text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
    } catch { /* Non-JSON tool content has no structured outcome. */ }
  }
  const code = data.code === "invalid_arguments" || data.code === "tool_not_found" || data.code === "upstream_unavailable" ? data.code : "tool_error";
  const outcome = data.rate_limited === true ? "rate_limited" : bucketToolOutcome(data.outcome);
  return {
    result: failed ? "error" : "success",
    ...(failed ? { error_code: code } : {}),
    ...(outcome ? { tool_outcome: outcome } : {}),
  };
}

