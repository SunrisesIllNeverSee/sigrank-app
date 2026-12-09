/**
 * lib/mcp/error-category.ts — bounded, privacy-safe failure category for
 * PostHog `$mcp_tool_call` events.
 *
 * `$mcp_error_message` is deleted before send (it can echo tool arguments), so
 * every failed call used to be just `$mcp_is_error=true`. This classifier runs
 * BEFORE the delete and emits one value from a fixed vocabulary; no message
 * text ever reaches telemetry. Reliability should be measured on `internal`
 * and `unavailable`; `validation`, `not_found`, `auth` and `rate_limited` are
 * caller mistakes or expected limits. Unknown text is `internal` so a real
 * fault is never hidden.
 *
 * Sources of the matched strings (code tokens are the `code` field our tools
 * put in the isError JSON body):
 *   - lib/mcp/tools/index.ts (sigrank server): invalid_arguments, invalid_change,
 *     no_changes, operator_not_found, no_telemetry, insufficient_field,
 *     tool_not_found, board_unavailable
 *   - lib/mcp/plugin/service.ts (sigrank-signalaf): INVALID_ARGUMENT,
 *     INVALID_CURSOR, UNSUPPORTED_SCOPE, NOT_FOUND, RATE_LIMITED,
 *     UPSTREAM_UNAVAILABLE, DELIVERY_FAILED, INTERNAL_ERROR
 *   - lib/mcp/standard.ts, lib/mcp/plugin/bug-report.ts, field-analysis.ts:
 *     thrown "X is required." / "must be ..." / INVALID_CURSOR
 *   - lib/exchange/mcp-sdk-server.ts, app/api/mcp/route.ts: missing_scope,
 *     upstream_unavailable, internal_error
 */
export const MCP_ERROR_CATEGORIES = [
  "validation",
  "not_found",
  "auth",
  "rate_limited",
  "unavailable",
  "internal",
] as const;

export type McpErrorCategory = (typeof MCP_ERROR_CATEGORIES)[number];

const CODE_CATEGORY: Record<string, McpErrorCategory> = {
  invalid_arguments: "validation",
  invalid_argument: "validation",
  invalid_change: "validation",
  invalid_cursor: "validation",
  invalid_params: "validation",
  invalid_request: "validation",
  no_changes: "validation",
  unsupported_scope: "validation",
  insufficient_field: "validation",
  operator_not_found: "not_found",
  no_telemetry: "not_found",
  tool_not_found: "not_found",
  not_found: "not_found",
  method_not_found: "not_found",
  missing_scope: "auth",
  unauthorized: "auth",
  forbidden: "auth",
  rate_limited: "rate_limited",
  board_unavailable: "unavailable",
  upstream_unavailable: "unavailable",
  delivery_failed: "unavailable",
  timeout: "unavailable",
  internal_error: "internal",
};

// Fallbacks for plain-text messages (thrown Errors, SDK validation text).
const TEXT_RULES: ReadonlyArray<readonly [RegExp, McpErrorCategory]> = [
  [/rate.?limit|too many requests|\b429\b/i, "rate_limited"],
  [/missing_scope|insufficient.?scope|unauthori[sz]ed|forbidden|sign.?in required|authentication required|permission/i, "auth"],
  [/timed? ?out|timeout|temporarily unavailable|is unavailable|not configured|read failed|upstream/i, "unavailable"],
  [/tool not found|unknown tool|method not found|operator not found|no operator with|not found|has no telemetry/i, "not_found"],
  [/invalid[ _]|is required|must be|required property|expected (number|string|object|array|boolean)|unsupported|valid (iso|codename)|input validation|zod|schema/i, "validation"],
];

/** Pure: maps the SDK error type and message to a fixed category. Never returns message text. */
export function classifyMcpError(errorType: unknown, errorMessage: unknown): McpErrorCategory {
  const message = typeof errorMessage === "string" ? errorMessage.slice(0, 4000) : "";
  // Our tools return JSON bodies with a `code`; the first one wins.
  const code = /"code"\s*:\s*"([A-Za-z_]+)"/.exec(message)?.[1]?.toLowerCase();
  if (code && code in CODE_CATEGORY) return CODE_CATEGORY[code];
  if (errorType === "validation") return "validation";
  for (const [pattern, category] of TEXT_RULES) if (pattern.test(message)) return category;
  return "internal";
}
