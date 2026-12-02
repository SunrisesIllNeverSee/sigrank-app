/**
 * lib/exchange/signal-requirements.ts — mirror values and matching for the
 * optional `requirements` block of exchange-signal/1.1.
 *
 * The signed revision document is the source of truth. The columns derived
 * here (`difficulty`, `capabilities`, `effort_band`) exist only so the list
 * endpoint can filter without reading every revision. Nothing here is
 * authoritative and nothing here hides a Signal from a caller who has not
 * asked for a filter.
 */

import type { SignalRequirements } from "@/lib/exchange-gateway/src/signal-types";

/** Coarse effort bands, smallest first. A band is derived from the estimate; it is never published itself. */
export const EFFORT_BANDS = ["under_15m", "15_60m", "1_4h", "over_4h"] as const;
export type EffortBand = (typeof EFFORT_BANDS)[number];

/** Upper bound, in minutes, of each band except the last. */
const BAND_LIMITS: Array<[EffortBand, number]> = [
  ["under_15m", 15],
  ["15_60m", 60],
  ["1_4h", 240],
];

/** Band for an effort estimate: agent minutes when given, otherwise human minutes. No estimate, no band. */
export function effortBand(effort: SignalRequirements["effort"] | undefined): EffortBand | null {
  const minutes = effort?.agentMinutes ?? effort?.humanMinutes;
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 0) return null;
  for (const [band, limit] of BAND_LIMITS) if (minutes <= limit) return band;
  return "over_4h";
}

/** Bands at or below `max`, for a `max_effort` filter. */
export function effortBandsUpTo(max: EffortBand): EffortBand[] {
  return EFFORT_BANDS.slice(0, EFFORT_BANDS.indexOf(max) + 1);
}

/** Capabilities compare case-insensitively on trimmed text. */
export function normalizeCapability(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizeCapabilities(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map(normalizeCapability).filter(Boolean))];
}

/** Columns mirrored on exchange_signals from a Signal's requirements. Null or empty when the Signal declares none. */
export function requirementMirror(requirements: SignalRequirements | undefined): {
  difficulty: string | null;
  capabilities: string[];
  effort_band: EffortBand | null;
} {
  return {
    difficulty: requirements?.difficulty ?? null,
    capabilities: normalizeCapabilities(requirements?.capabilities),
    effort_band: effortBand(requirements?.effort),
  };
}

/**
 * Number of the agent's registered capabilities that a Signal asks for.
 * Used only to order results for `match=mine`.
 */
export function capabilityOverlap(signalCapabilities: readonly string[] | undefined, agentCapabilities: readonly string[]): number {
  const wanted = new Set(normalizeCapabilities(signalCapabilities));
  if (wanted.size === 0) return 0;
  return normalizeCapabilities(agentCapabilities).filter((capability) => wanted.has(capability)).length;
}
