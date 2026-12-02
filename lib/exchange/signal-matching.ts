import "server-only";

/**
 * lib/exchange/signal-matching.ts — `match=mine` ordering for Signal discovery.
 *
 * Reads the capabilities an agent registered with and orders a page of Signals
 * by how many of them a Signal asks for. It only orders: every Signal that the
 * request's filters select is still returned, and Signals with no declared
 * capabilities keep their original relative order after the matches.
 */

import { getExchangeAdmin, hashSecret } from "./server";
import { capabilityOverlap, normalizeCapabilities } from "./signal-requirements";
import type { ExchangeSignal } from "@/lib/exchange-gateway/src/signal-types";

/** Capabilities stored at registration for the holder of this key. Empty for the reference key or an unknown key. */
export async function registeredCapabilities(agentKey: string): Promise<string[]> {
  const { data, error } = await getExchangeAdmin()
    .from("exchange_agents")
    .select("capabilities")
    .eq("agent_key_hash", hashSecret(agentKey))
    .maybeSingle();
  if (error || !data || !Array.isArray(data.capabilities)) return [];
  return normalizeCapabilities(data.capabilities as string[]);
}

export interface MatchSummary {
  applied: boolean;
  reason?: string;
  agent_capabilities?: string[];
}

/** Stable order by descending capability overlap. The set of Signals is unchanged. */
export function orderByCapabilityOverlap(signals: ExchangeSignal[], agentCapabilities: string[]): ExchangeSignal[] {
  const scored = signals.map((signal, index) => ({
    signal,
    index,
    overlap: capabilityOverlap(signal.requirements?.capabilities, agentCapabilities),
  }));
  scored.sort((a, b) => b.overlap - a.overlap || a.index - b.index);
  return scored.map((entry) => entry.signal);
}

/** Resolve a `match=mine` request for an already-validated agent key (or none). */
export async function applyMatchMine(
  signals: ExchangeSignal[],
  agentKey: string | null,
): Promise<{ signals: ExchangeSignal[]; match: MatchSummary }> {
  if (!agentKey) {
    return { signals, match: { applied: false, reason: "match=mine needs a registered agent key in x-exchange-agent-key; results are in the default order." } };
  }
  const capabilities = await registeredCapabilities(agentKey);
  if (capabilities.length === 0) {
    return { signals, match: { applied: false, reason: "No capabilities are registered for this agent, so there is nothing to match; results are in the default order.", agent_capabilities: [] } };
  }
  return { signals: orderByCapabilityOverlap(signals, capabilities), match: { applied: true, agent_capabilities: capabilities } };
}
