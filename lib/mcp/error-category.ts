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

const CODE_CATEGORY: ReadonlyMap<string, McpErrorCategory> = new Map<string, McpErrorCategory>([
  ["invalid_arguments", "validation"],
  ["invalid_argument", "validation"],
  ["invalid_change", "validation"],
  ["invalid_cursor", "validation"],
  ["invalid_params", "validation"],
  ["invalid_request", "validation"],
  ["no_changes", "validation"],
  ["unsupported_scope", "validation"],
  ["insufficient_field", "validation"],
  ["operator_not_found", "not_found"],
  ["no_telemetry", "not_found"],
  ["tool_not_found", "not_found"],
  ["not_found", "not_found"],
  ["method_not_found", "not_found"],
  ["missing_scope", "auth"],
  ["unauthorized", "auth"],
  ["forbidden", "auth"],
  ["rate_limited", "rate_limited"],
  ["board_unavailable", "unavailable"],
  ["upstream_unavailable", "unavailable"],
  ["delivery_failed", "unavailable"],
  ["timeout", "unavailable"],
  ["internal_error", "internal"],
]);

// Fallbacks for plain-text messages. Deliberately narrow: anchored phrases that
// match our own thrown messages (lib/mcp/standard.ts, plugin/bug-report.ts) and
// the SDK's unknown-tool text. Broad words (permission, schema, not found,
// invalid) would hide real server faults such as Postgres errors, so they are
// not matched; when in doubt the answer is `internal`.
const TEXT_RULES: ReadonlyArray<readonly [RegExp, McpErrorCategory]> = [
  [/\brate.?limit(ed)?\b|^too many (requests|beta reports)/i, "rate_limited"],
  [/\bmissing_scope\b|\binsufficient_scope\b|\bsign.?in required\b|\bauthentication required\b/i, "auth"],
  [/\btimed out\b/i, "unavailable"],
  [/^(tool|method) not found\b|^unknown tool\b|\bno operator with codename\b/i, "not_found"],
  [/^[A-Za-z_.]+ is required\.?$/, "validation"],
  [/^[A-Za-z_.]+ must (be|contain) /, "validation"],
  [/^The user must explicitly approve/, "validation"],
];

function codeFromJson(message: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(message);
    if (parsed && typeof parsed === "object") {
      const top = (parsed as { code?: unknown }).code;
      if (typeof top === "string") return top;
      const nested = (parsed as { error?: unknown }).error;
      if (nested && typeof nested === "object" && typeof (nested as { code?: unknown }).code === "string") {
        return (nested as { code: string }).code;
      }
    }
    return undefined;
  } catch {
    // Truncated or non-JSON text: first "code" field, best effort.
    return /"code"\s*:\s*"([A-Za-z0-9_-]+)"/.exec(message)?.[1];
  }
}

/** The text rules run on the raw message, or on a JSON body's top-level string `error` (e.g. {"error":"Method not found"}). */
function plainErrorText(message: string): string {
  try {
    const parsed: unknown = JSON.parse(message);
    const err = parsed && typeof parsed === "object" ? (parsed as { error?: unknown }).error : undefined;
    return typeof err === "string" ? err.trim() : message;
  } catch {
    return message;
  }
}

function checked(category: McpErrorCategory | undefined): McpErrorCategory {
  return category !== undefined && (MCP_ERROR_CATEGORIES as readonly string[]).includes(category) ? category : "internal";
}

/** Pure: maps the SDK error type and message to a fixed category. Never returns message text. */
export function classifyMcpError(errorType: unknown, errorMessage: unknown): McpErrorCategory {
  const message = typeof errorMessage === "string" ? errorMessage.slice(0, 4000).trim() : "";
  const code = codeFromJson(message)?.toLowerCase();
  const fromCode = code === undefined ? undefined : CODE_CATEGORY.get(code);
  if (fromCode) return checked(fromCode);
  if (errorType === "validation") return "validation";
  const text = plainErrorText(message);
  for (const [pattern, category] of TEXT_RULES) if (pattern.test(text)) return checked(category);
  return "internal";
}
