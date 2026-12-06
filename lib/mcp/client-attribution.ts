/**
 * lib/mcp/client-attribution.ts - privacy-safe, bounded client attribution for
 * all three MCP servers (Exchange, SigRank, Analyst).
 *
 * Why: the Nov 2026 forensic investigation could not attribute two discovery
 * declines to any client. The durable log stored no User-Agent, `client_name`
 * came from a non-standard header nobody sends, and protocol version was only
 * recorded from #486.
 *
 * What this module produces (same field names in Supabase
 * `exchange_mcp_calls.metadata` and in PostHog event properties):
 *   client_family          fixed allow-list (CLIENT_FAMILIES); "unknown" is kept, never guessed
 *   client_version_bucket  "major" or "major.minor" only, or "unknown"
 *   ua_family              coarse bucket of the User-Agent (UA_FAMILIES); never the raw UA
 *   protocol_revision      a known MCP spec revision, "other", or "unspecified"
 *   traffic_class          probe | client | client_error | unknown
 *   attribution_confidence high | medium | low | none
 *
 * Signals (all client-supplied and UNVERIFIED; none proves identity):
 *   1. initialize params.clientInfo {name, version}  (only on the initialize call)
 *   2. User-Agent header
 *   3. non-standard mcp-client-name / mcp-client-version headers, if present
 *   4. MCP-Protocol-Version header or initialize params.protocolVersion
 *
 * Later calls in a session: the transports are stateless (no session store, no
 * new storage), so clientInfo is NOT carried forward. Non-initialize calls
 * are attributed from the User-Agent (and optional headers) only, and
 * therefore usually have confidence "medium" at best. Join on request_id or
 * the hashed Mcp-Session-Id in PostHog if you need the initialize's family.
 *
 * Privacy: raw IP, raw User-Agent, auth headers, prompts, tool arguments and
 * geo are never read here or stored. ip_hash is a keyed hash of an IP address:
 * it is NOT a user and NOT a verified agent (shared NATs, proxies, and
 * crawlers rotate it). Every string input is truncated before matching and the
 * outputs come only from the fixed sets below, so hostile or oversized input
 * cannot widen what is stored.
 *
 * A defunct hosted directory (shut down 2026-10-31) has no dedicated family; a repo
 * test forbids naming it in lib/. Such crawlers map to "registry_crawler" or "unknown".
 *
 * Historical rows written before this shipped have no `client_family` key in
 * metadata. Treat a missing key as "unrecorded". They are not backfilled.
 */

import { MCP_SERVED_PROTOCOL_VERSIONS } from "@/lib/mcp/contract";

export const CLIENT_FAMILIES = [
  "claude_desktop", "claude_code", "claude_ai", "chatgpt", "codex", "cursor", "vscode",
  "mcp_inspector", "ts_sdk", "python_sdk", "glama", "pulsemcp",
  "registry_crawler", "uptime_monitor", "curl", "http_library", "browser", "unknown",
] as const;
export type ClientFamily = (typeof CLIENT_FAMILIES)[number];

export const UA_FAMILIES = [
  "claude", "openai", "codex", "browser", "curl", "node", "python", "go", "java",
  "bot", "other", "none",
] as const;
export type UaFamily = (typeof UA_FAMILIES)[number];

export const TRAFFIC_CLASSES = ["probe", "client", "client_error", "unknown"] as const;
export type TrafficClass = (typeof TRAFFIC_CLASSES)[number];

export const ATTRIBUTION_CONFIDENCE = ["high", "medium", "low", "none"] as const;
export type AttributionConfidence = (typeof ATTRIBUTION_CONFIDENCE)[number];

/** Derived from lib/mcp/contract.ts (advertised + served-unadvertised); never a separate hand-kept list. */
export const PROTOCOL_REVISIONS = MCP_SERVED_PROTOCOL_VERSIONS;
const PROTOCOL_SET = new Set<string>(PROTOCOL_REVISIONS);

export interface ClientAttribution {
  client_family: ClientFamily;
  client_version_bucket: string;
  ua_family: UaFamily;
  protocol_revision: string;
  traffic_class: TrafficClass;
  attribution_confidence: AttributionConfidence;
}

export interface AttributionInput {
  /** initialize params.clientInfo; untrusted, any shape. */
  clientInfo?: unknown;
  /** Raw User-Agent header: classified, never returned or stored. */
  userAgent?: string | null;
  /** Non-standard mcp-client-name header (if any). */
  headerClientName?: string | null;
  headerClientVersion?: string | null;
  protocolVersion?: unknown;
  /** Result of the existing probe detection (lib/mcp/traffic.ts). */
  isProbe?: boolean;
  /** "success" | "error" | "denied" | "rate_limited" | "invalid_request" (or PostHog is_error mapped). */
  result?: string;
}

const MAX_INPUT = 160;

function clip(value: unknown): string {
  return typeof value === "string" ? value.slice(0, MAX_INPUT).trim() : "";
}

export function bucketProtocolRevision(version: unknown): string {
  if (version == null || version === "") return "unspecified";
  return typeof version === "string" && PROTOCOL_SET.has(version) ? version : "other";
}

/** Major or major.minor only. Dates, hashes, long or hostile strings become "unknown". */
export function bucketClientVersion(version: unknown): string {
  const v = clip(version);
  const m = /^v?(\d{1,3})(?:\.(\d{1,3}))?(?![\d])(?:$|[.\-+_ (])/.exec(v);
  if (!m) return "unknown";
  return m[2] !== undefined ? `${Number(m[1])}.${Number(m[2])}` : `${Number(m[1])}`;
}

/** Ordered: first match wins. Names (clientInfo) and UAs share the table. */
const FAMILY_RULES: ReadonlyArray<[RegExp, ClientFamily]> = [
  [/glama/i, "glama"],
  [/pulse-?mcp/i, "pulsemcp"],
  [/uptime|monitor|pingdom|statuscake|healthcheck|health-check|site24x7|betterstack|better stack|nagios/i, "uptime_monitor"],
  [/mcp-index|mcpyp|mcpbeat|registry|crawler|spider|indexer|scanner|centinela|rugpull|trimtabverifier|reliability-bureau|agent-tools\.cloud|acton-skill|probe|bot\b|bot\//i, "registry_crawler"],
  [/codex/i, "codex"],
  [/claude[-_ ]?code/i, "claude_code"],
  [/claude[-_ ]?desktop/i, "claude_desktop"],
  [/claude[-_ ]?ai|claude-user|^claude$|anthropic/i, "claude_ai"],
  [/openai|chatgpt/i, "chatgpt"],
  [/cursor/i, "cursor"],
  [/vscode|visual studio code|vs ?code/i, "vscode"],
  [/inspector/i, "mcp_inspector"],
  [/modelcontextprotocol\/sdk|@modelcontextprotocol|mcp-sdk|typescript-sdk/i, "ts_sdk"],
  [/python-sdk|^mcp$|fastmcp/i, "python_sdk"],
];

/** Families that are transport hints rather than an application identity. */
const GENERIC: ReadonlySet<ClientFamily> = new Set(["curl", "http_library", "browser", "ts_sdk", "python_sdk", "unknown"]);
const PROBE_FAMILIES: ReadonlySet<ClientFamily> = new Set(["glama", "pulsemcp", "registry_crawler", "uptime_monitor"]);

/** Family implied by a clientInfo name or an mcp-client-name header. */
export function familyFromName(name: unknown): ClientFamily {
  const n = clip(name);
  if (!n) return "unknown";
  for (const [re, family] of FAMILY_RULES) if (re.test(n)) return family;
  return "unknown";
}

/** Coarse User-Agent bucket + the family it implies. Raw UA is never returned. */
export function classifyUserAgent(userAgent: unknown): { ua_family: UaFamily; family: ClientFamily } {
  const ua = clip(userAgent);
  if (!ua) return { ua_family: "none", family: "unknown" };
  const named = familyFromName(ua);
  if (named !== "unknown") {
    const ua_family: UaFamily = named === "codex" ? "codex"
      : named === "claude_ai" || named === "claude_code" || named === "claude_desktop" ? "claude"
      : named === "chatgpt" ? "openai"
      : PROBE_FAMILIES.has(named) ? "bot" : "other";
    return { ua_family, family: named };
  }
  if (/^curl\//i.test(ua)) return { ua_family: "curl", family: "curl" };
  if (/mozilla\/|chrome\/|safari\/|firefox\/|edg\//i.test(ua)) return { ua_family: "browser", family: "browser" };
  if (/^node|undici|node-fetch|axios|got\/|^bun\/|^deno\//i.test(ua)) return { ua_family: "node", family: "http_library" };
  if (/python|httpx|aiohttp|requests|urllib/i.test(ua)) return { ua_family: "python", family: "http_library" };
  if (/^go-http-client|^okhttp|^java|apache-httpclient|jersey/i.test(ua)) {
    return { ua_family: /^go-/i.test(ua) ? "go" : "java", family: "http_library" };
  }
  return { ua_family: "other", family: "unknown" };
}

function clientInfoParts(clientInfo: unknown): { name: string; version: string } {
  if (!clientInfo || typeof clientInfo !== "object" || Array.isArray(clientInfo)) return { name: "", version: "" };
  const o = clientInfo as Record<string, unknown>;
  return { name: clip(o.name), version: clip(o.version) };
}

export function attributeClient(input: AttributionInput): ClientAttribution {
  const info = clientInfoParts(input.clientInfo);
  const infoFamily = familyFromName(info.name);
  const headerFamily = familyFromName(input.headerClientName);
  const ua = classifyUserAgent(input.userAgent);

  // Application identity from the self-declared name (clientInfo first, header second).
  const nameFamily: ClientFamily = infoFamily !== "unknown" ? infoFamily : headerFamily;
  const nameSignal = Boolean(info.name || clip(input.headerClientName));
  const uaSignal = ua.ua_family !== "none";

  let family: ClientFamily = "unknown";
  let confidence: AttributionConfidence = "none";

  if (nameFamily !== "unknown" && ua.family !== "unknown") {
    if (nameFamily === ua.family) { family = nameFamily; confidence = "high"; }
    else if (GENERIC.has(ua.family) && !GENERIC.has(nameFamily)) { family = nameFamily; confidence = "medium"; }
    else if (GENERIC.has(nameFamily) && !GENERIC.has(ua.family)) { family = ua.family; confidence = "medium"; }
    else if (GENERIC.has(nameFamily) && GENERIC.has(ua.family)) { family = nameFamily; confidence = "medium"; } // e.g. SDK name over an http-library UA
    else { family = "unknown"; confidence = "low"; } // two specific, disagreeing claims: do not guess
  } else if (nameFamily !== "unknown") {
    family = nameFamily; confidence = "medium";
  } else if (ua.family !== "unknown") {
    family = ua.family; confidence = "medium";
  } else if (nameSignal || uaSignal) {
    confidence = "low"; // something was sent but matched nothing we recognise
  }

  const versionSource = info.version || clip(input.headerClientVersion);
  const probe = input.isProbe === true || PROBE_FAMILIES.has(family);
  const failed = input.result != null && input.result !== "success";
  const traffic_class: TrafficClass = probe ? "probe"
    : confidence === "none" ? "unknown"
    : failed ? "client_error"
    : family === "unknown" ? "unknown"
    : "client";

  return {
    client_family: family,
    client_version_bucket: versionSource ? bucketClientVersion(versionSource) : "unknown",
    ua_family: ua.ua_family,
    protocol_revision: bucketProtocolRevision(input.protocolVersion),
    traffic_class,
    attribution_confidence: confidence,
  };
}

/**
 * Bound a client-supplied header string before it is stored or exported:
 * at most 64 chars from a small charset (anything else becomes "_"). Raw
 * mcp-client-name / mcp-client-version headers are untrusted input; unbounded
 * they would let any caller write arbitrary text into Supabase and PostHog.
 */
export function boundClientField(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const s = value.slice(0, 64).replace(/[^A-Za-z0-9._/+ -]/g, "_").trim();
  return s || undefined;
}
