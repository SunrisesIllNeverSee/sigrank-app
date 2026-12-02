import type { McpResult } from "@/lib/exchange/mcp-observability";

const TOOL_OUTCOMES = new Set([
  "signals_found", "signals_empty", "validated", "signal_found", "attempt_found", "participation_guidance",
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

const RESOURCE_ID = /^[A-Za-z0-9_.:-]{1,200}$/;
const EXCHANGE_SIGNAL_TOOLS = new Set([
  "exchange_get_signal", "exchange_get_attempt", "exchange_validate_submission",
  "exchange_create_attempt", "exchange_submit_attempt", "exchange_create_proposal_from_attempt",
]);

/**
 * Signal and attempt ids for an Exchange tool call, for the durable call log.
 * Only ids that pass a strict character check are kept. The ids come from the
 * call's arguments and, for a newly created attempt, from the result. Never an
 * actor, a key or any body text.
 */
export function exchangeToolRefs(toolName: string, args: Record<string, unknown>, result: unknown): { signal_id?: string; attempt_id?: string } {
  if (!EXCHANGE_SIGNAL_TOOLS.has(toolName)) return {};
  const ok = (v: unknown): v is string => typeof v === "string" && RESOURCE_ID.test(v);
  const refs: { signal_id?: string; attempt_id?: string } = {};
  if (ok(args.signal_id)) refs.signal_id = args.signal_id;
  if (ok(args.attempt_id)) refs.attempt_id = args.attempt_id;
  if (!refs.attempt_id && toolName === "exchange_create_attempt") {
    const data = parseResultData(result);
    if (data.operation === "attempt_created" && ok(data.resource_id)) refs.attempt_id = data.resource_id;
  }
  return refs;
}

function parseResultData(result: unknown): Record<string, unknown> {
  const r = result && typeof result === "object" ? result as { content?: Array<{ type?: string; text?: string }> } : {};
  const content = r.content?.[0];
  if (content?.type === "text" && typeof content.text === "string" && content.text.length <= 65536) {
    try {
      const parsed: unknown = JSON.parse(content.text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch { /* Non-JSON tool content has no structured data. */ }
  }
  return {};
}

/** Observe protocol status separately from the structured business outcome. */
export function classifyMcpToolResult(result: unknown): {
  result: McpResult; error_code?: string; tool_outcome?: string;
} {
  const r = result && typeof result === "object" ? result as {
    isError?: boolean; content?: Array<{ type?: string; text?: string }>;
  } : {};
  const failed = r.isError === true;
  const data = parseResultData(result);
  const code = data.code === "invalid_arguments" || data.code === "tool_not_found" || data.code === "upstream_unavailable" ? data.code : "tool_error";
  const outcome = data.rate_limited === true ? "rate_limited" : bucketToolOutcome(data.outcome);
  return {
    result: failed ? "error" : "success",
    ...(failed ? { error_code: code } : {}),
    ...(outcome ? { tool_outcome: outcome } : {}),
  };
}

