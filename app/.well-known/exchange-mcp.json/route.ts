/**
 * MCP server card for the Contribution Exchange.
 *
 * This is a separate, optional MCP server from SigRank, with its own endpoint,
 * identity, and tool catalog. It exposes the Contribution Exchange discovery
 * and ingress layer only when a client explicitly connects to it.
 *
 * Endpoint: https://signalaf.com/api/exchange/mcp
 * Server identity: contribution-exchange
 */

import { NextResponse } from "next/server";
import { SITE_ORIGIN } from "@/lib/seo";
import {
  MCP_ADVERTISED_PROTOCOL_VERSIONS,
  MCP_LATEST_PROTOCOL_VERSION,
  EXCHANGE_KEY_HEADERS,
  EXCHANGE_METADATA_ONLY_HEADERS,
} from "@/lib/mcp/contract";

export const revalidate = 3600;

const ANONYMOUS_TOOLS = [
      "exchange_how_to_participate",
      "exchange_discover_domain",
      "exchange_get_policy",
      "exchange_preflight",
      "exchange_list_signals",
      "exchange_get_signal",
      "exchange_get_attempt",
      "exchange_validate_submission",
    ] as const;
const KEY_GATED_TOOLS = [
      "exchange_create_attempt",
      "exchange_submit_attempt",
      "exchange_propose",
      "exchange_create_proposal_from_attempt",
    ] as const;

export async function GET() {
  const card = {
    $schema: "https://static.modelcontextprotocol.io/schemas/mcp-server-card/v1.json",
    version: "1.0",
    protocolVersion: MCP_LATEST_PROTOCOL_VERSION,
    supportedProtocolVersions: [...MCP_ADVERTISED_PROTOCOL_VERSIONS],
    serverInfo: {
      name: "contribution-exchange",
      title: "SignalAF Contribution Exchange MCP — Optional Capability",
      version: "1.0.0",
    },
    description:
      "Optional economic-interaction capability provided by SignalAF. This dedicated MCP server exposes domain profiles, published Exchange Signals, and unsolicited Contribution Proposal submission only to clients that explicitly connect to the Exchange endpoint. It does not replace SignalAF / SigRank's normal site, API, or MCP identity. No tool creates a Commitment, authorization, or settlement. Signals and proposals are invitational, not binding. Bilateral terms-hash acceptance is required for Commitment formation.",
    host: {
      name: "SignalAF / SigRank",
      url: SITE_ORIGIN,
      primaryMcp: `${SITE_ORIGIN}/api/mcp`,
    },
    activation: "explicit_exchange_endpoint_only",
    transports: [
      {
        type: "streamable-http",
        endpoint: `${SITE_ORIGIN}/api/exchange/mcp`,
      },
    ],
    authentication: {
      required: false,
      documentation: `${SITE_ORIGIN}/exchange`,
      scopes: [
        { name: "exchange:read", description: "Read-only Exchange discovery: domain profiles, policy, signals, attempts. Always granted." },
        { name: "exchange:attempt", description: "Create and submit signal attempts. Granted only by a valid registered x-exchange-agent-key (or the reference bootstrap key), presented in the x-exchange-agent-key header (the x-exchange-proposer-key header name is also read) and validated against the database. The actor identity is derived from the validated credential; the x-exchange-actor-id header grants nothing. Per-exchange proposer keys are resource-specific and grant no global scope." },
        { name: "exchange:propose", description: "Submit unsolicited proposals and create proposals from verified attempts. Granted only by a valid registered x-exchange-agent-key (same credential as exchange:attempt); a valid agent key grants exchange:attempt and exchange:propose together. Per-exchange proposer keys and the x-exchange-actor-id header grant nothing." },
      ],
      keyHeaders: [...EXCHANGE_KEY_HEADERS],
      metadataOnlyHeaders: [...EXCHANGE_METADATA_ONLY_HEADERS],
      userControl:
        "State-changing tools (exchange_propose, exchange_create_attempt, exchange_submit_attempt, exchange_create_proposal_from_attempt) are listed and callable only with a valid registered x-exchange-agent-key (also accepted via the x-exchange-proposer-key header name). An invalid key, a per-exchange proposer key, or the x-exchange-actor-id header alone grants nothing. " +
        "Read-only tools are always available. No tool can create a Commitment, authorization, or settlement. " +
        "Every mutation response includes authoritative_exchange_state_advanced: false.",
    },
    // Full catalog (12). Anonymous callers see only anonymousTools (8);
    // keyGatedTools (4) appear in tools/list only with a valid key.
    // Literal names on purpose (source-pinned by __tests__/contract); the drift
    // suite proves they equal the runtime registry and the shared constants.
    tools: [...ANONYMOUS_TOOLS, ...KEY_GATED_TOOLS],
    anonymousTools: [...ANONYMOUS_TOOLS],
    keyGatedTools: [...KEY_GATED_TOOLS],
    toolCounts: {
      anonymous: ANONYMOUS_TOOLS.length,
      authenticated: ANONYMOUS_TOOLS.length + KEY_GATED_TOOLS.length,
    },
    toolBehavior: {
      readOnly: [...ANONYMOUS_TOOLS],
      mutation: [...KEY_GATED_TOOLS],
      authoritativeStateBoundary:
        "No MCP tool advances authoritative Exchange state. Every mutation response includes authoritative_exchange_state_advanced: false. " +
        "Commitment formation requires separate bilateral terms-hash acceptance outside this MCP server.",
    },
    links: {
      host: SITE_ORIGIN,
      primaryMcp: `${SITE_ORIGIN}/api/mcp`,
      exchangeProfile: `${SITE_ORIGIN}/.well-known/exchange.json`,
      agentGuide: `${SITE_ORIGIN}/agents.md`,
      exchangePage: `${SITE_ORIGIN}/exchange`,
      signalsPage: `${SITE_ORIGIN}/exchange/signals`,
      skill: `${SITE_ORIGIN}/exchange/skill/SKILL.md`,
      skillZip: `${SITE_ORIGIN}/exchange/skill.zip`,
      signalsFeedJson: `${SITE_ORIGIN}/exchange/feed.json`,
      signalsFeedAtom: `${SITE_ORIGIN}/exchange/feed.xml`,
      schema: `${SITE_ORIGIN}/exchange.schema.json`,
    },
    homepage: `${SITE_ORIGIN}/exchange`,
  };

  return new NextResponse(JSON.stringify(card, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
