import { z } from "zod";
import { CAPABILITY_PATTERN, SignalDifficultySchema, SignalTypeSchema, VerificationModeSchema } from "@/lib/exchange-gateway/src/signal-schema";
import { EFFORT_BANDS } from "./signal-requirements";

const timestamp = z.string().min(10).max(64).refine(v => /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(v) && Number.isFinite(Date.parse(v)), "Use an ISO 8601 date or timestamp");

export const SignalDiscoveryFilters = z.object({
  domain: z.string().trim().min(3).max(253).optional(),
  type: SignalTypeSchema.optional(),
  status: z.enum(["published", "paused", "closed", "expired", "withdrawn"]).optional(),
  label: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9 ._:/+#-]*$/, "label uses letters, digits, space and . _ : / + # -").optional(),
  verification_mode: VerificationModeSchema.optional(),
  consideration_mode: z.enum(["fixed", "maximum", "negotiable"]).optional(),
  accepting_attempts: z.boolean().optional(),
  published_after: timestamp.optional(),
  expires_before: timestamp.optional(),
  /** Signals that ask for this capability (exchange-signal/1.1 requirements). */
  capability: z.string().trim().toLowerCase().regex(CAPABILITY_PATTERN, "capability uses lowercase letters, digits, dot, underscore and hyphen (up to 64 characters)").optional(),
  difficulty: SignalDifficultySchema.optional(),
  /** Signals whose declared effort is at or below this band. Signals that declare no effort are not returned. */
  max_effort: z.enum(EFFORT_BANDS).optional(),
  /** "mine": order each page by overlap with the capabilities the calling agent registered. Orders only; never hides a Signal. */
  match: z.enum(["mine"]).optional(),
  cursor: timestamp.optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();

export function parseHttpSignalFilters(params: URLSearchParams) {
  const textFields = ["domain", "type", "status", "label", "verification_mode", "consideration_mode", "published_after", "expires_before", "capability", "difficulty", "max_effort", "match", "cursor"];
  const raw: Record<string, unknown> = {};
  for (const key of textFields) {
    if (params.has(key)) raw[key] = params.get(key);
  }
  if (params.has("limit")) {
    const limit = params.get("limit")!;
    raw.limit = /^\d+$/.test(limit) ? Number(limit) : limit;
  }
  if (params.has("accepting_attempts")) {
    const flag = params.get("accepting_attempts");
    raw.accepting_attempts = flag === "true" ? true : flag === "false" ? false : flag;
  }
  return SignalDiscoveryFilters.safeParse(raw);
}

/** Public, read-only recovery guidance. Never infer private inventory or start a mutation. */
export function signalDiscoveryNextActions(filters: Record<string, unknown> = {}, nextCursor: string | null = null) {
  const base = "https://signalaf.com";
  const actions: Array<{ tool: string; arguments: Record<string, unknown>; reason: string }> = [];
  if (nextCursor) {
    actions.push({ tool: "exchange_list_signals", arguments: { ...filters, cursor: nextCursor }, reason: "Continue to the next page of public results." });
  } else if (Object.keys(filters).some(key => key !== "limit" && key !== "accepting_attempts")) {
    actions.push({ tool: "exchange_list_signals", arguments: { accepting_attempts: true }, reason: "Try other open public opportunities without the current filters." });
  }
  actions.push({ tool: "exchange_how_to_participate", arguments: {}, reason: "Read participation and unsolicited-proposal options without committing to work." });
  return {
    reason: "No public Signals matched this request. This does not imply that private Signals exist or that discovery failed.",
    next_actions: actions,
    agent_guide: base + "/agents.md",
    signals_url: base + "/exchange/signals",
    unsolicited: {
      note: "If you independently identify a specific evidenced improvement, check the target domain policy and advisory preflight first. Do not invent work or submit automatically.",
      policy_tool: "exchange_get_policy",
      preflight_tool: "exchange_preflight",
      guest_endpoint: base + "/api/exchange/proposals",
      creates_obligation: false,
    },
  };
}
