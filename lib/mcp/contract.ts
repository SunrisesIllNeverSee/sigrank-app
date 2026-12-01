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
 * (__tests__/mcp/contract-drift.test.ts) asserts every one of them is accepted
 * by the SDK that actually serves the routes, so this list cannot outrun the
 * runtime. Plain constants only: safe to import from routes, tests and scripts.
 */

/** Versions served through the legacy initialize handshake. */
export const MCP_LEGACY_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

/** Version served through the stateless per-request envelope. */
export const MCP_STATELESS_PROTOCOL_VERSION = "2026-07-28" as const;

/** Newest first. This is what cards and registry entries advertise. */
export const MCP_ADVERTISED_PROTOCOL_VERSIONS = [
  MCP_STATELESS_PROTOCOL_VERSION,
  ...MCP_LEGACY_PROTOCOL_VERSIONS,
] as const;

export const MCP_LATEST_PROTOCOL_VERSION = MCP_STATELESS_PROTOCOL_VERSION;

/** Human sentence for pages and docs. Derived, never hand-typed. */
export const MCP_PROTOCOL_VERSIONS_TEXT = MCP_ADVERTISED_PROTOCOL_VERSIONS.join(", ");

/**
 * Exchange credential headers. A valid key (checked against the database)
 * grants BOTH exchange:attempt and exchange:propose. The x-exchange-actor-id
 * header grants nothing: it is observability metadata only.
 */
export const EXCHANGE_KEY_HEADERS = ["x-exchange-agent-key", "x-exchange-proposer-key"] as const;
export const EXCHANGE_METADATA_ONLY_HEADERS = ["x-exchange-actor-id"] as const;

export const EXCHANGE_ANONYMOUS_TOOLS = [
  "exchange_discover_domain",
  "exchange_get_policy",
  "exchange_preflight",
  "exchange_list_signals",
  "exchange_get_signal",
  "exchange_get_attempt",
] as const;

/** Listed by tools/list only when the request carries a valid key. */
export const EXCHANGE_KEY_GATED_TOOLS = [
  "exchange_create_attempt",
  "exchange_submit_attempt",
  "exchange_propose",
  "exchange_create_proposal_from_attempt",
] as const;
