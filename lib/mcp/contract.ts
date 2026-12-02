/**
 * lib/mcp/contract.ts - single source for the MCP protocol-version and
 * Exchange-auth claims that public manifests, server cards and docs advertise.
 *
 * All three MCP routes (/api/mcp, /api/exchange/mcp, /api/plugins/sigrank/mcp)
 * are mounted on createMcpHandler from @modelcontextprotocol/server, which owns
 * era classification:
 *   - legacy 2025-era initialize handshake (stateless fallback), and
 *   - the stateless 2026-07-28 per-request envelope with server/discover.
 *
 * Manifests advertise the versions below. The drift suite
 * (__tests__/mcp/contract-drift.test.ts) compares them with the SDK that
 * actually serves the routes in both directions (advertised => served, served
 * => advertised or explicitly unadvertised) and drives the real routes once per
 * advertised version, so this list can neither outrun nor lag the runtime.
 * Plain constants only: safe to import from routes, tests and scripts.
 */

/** Versions served through the legacy initialize handshake. */
export const MCP_LEGACY_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

/**
 * Versions the SDK serves through the legacy initialize handshake but that are
 * deliberately NOT advertised in manifests/cards (pre-2025-03-26 clients; no
 * allowlist expansion). Listed so the drift suite can check the advertised set
 * against the SDK's supported list in BOTH directions: any version the SDK
 * serves must be either advertised or named here, and everything named here
 * must still be served.
 */
export const MCP_SERVED_UNADVERTISED_PROTOCOL_VERSIONS = ["2024-11-05", "2024-10-07"] as const;

/** Version served through the stateless per-request envelope. */
export const MCP_STATELESS_PROTOCOL_VERSION = "2026-07-28" as const;

/** Newest first. This is what cards and registry entries advertise. */
export const MCP_ADVERTISED_PROTOCOL_VERSIONS = [
  MCP_STATELESS_PROTOCOL_VERSION,
  ...MCP_LEGACY_PROTOCOL_VERSIONS,
] as const;

export const MCP_LATEST_PROTOCOL_VERSION = MCP_STATELESS_PROTOCOL_VERSION;

/**
 * Every version the routes actually serve: advertised plus served-unadvertised.
 * Telemetry buckets (protocol_revision / protocol_version) use this list so a
 * served 2024-era client is recorded under its real version, never "other".
 * Single source: no other module may keep its own version list.
 */
export const MCP_SERVED_PROTOCOL_VERSIONS = [
  ...MCP_ADVERTISED_PROTOCOL_VERSIONS,
  ...MCP_SERVED_UNADVERTISED_PROTOCOL_VERSIONS,
] as const;

/** Human sentence for pages and docs. Derived, never hand-typed. */
export const MCP_PROTOCOL_VERSIONS_TEXT = MCP_ADVERTISED_PROTOCOL_VERSIONS.join(", ");

/**
 * Exchange credential headers. resolveScopes reads a key from either header
 * name, but only a registered agent key (or the reference bootstrap key,
 * validated by validateAgentKey) grants scopes: it grants BOTH
 * exchange:attempt and exchange:propose. A per-exchange proposer key is
 * resource-specific and grants nothing here. The x-exchange-actor-id header
 * grants nothing: it is observability metadata only.
 */
export const EXCHANGE_KEY_HEADERS = ["x-exchange-agent-key", "x-exchange-proposer-key"] as const;
export const EXCHANGE_METADATA_ONLY_HEADERS = ["x-exchange-actor-id"] as const;

export const EXCHANGE_ANONYMOUS_TOOLS = [
  "exchange_how_to_participate",
  "exchange_discover_domain",
  "exchange_get_policy",
  "exchange_preflight",
  "exchange_list_signals",
  "exchange_get_signal",
  "exchange_get_attempt",
  "exchange_validate_submission",
] as const;

/** Listed by tools/list only when the request carries a valid key. */
export const EXCHANGE_KEY_GATED_TOOLS = [
  "exchange_create_attempt",
  "exchange_submit_attempt",
  "exchange_propose",
  "exchange_create_proposal_from_attempt",
] as const;
