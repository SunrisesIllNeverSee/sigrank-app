import "server-only";

/**
 * lib/exchange/experiments.ts — experiment registry for the Contribution Exchange.
 *
 * - An experiment is a named switch in lib/flags.ts plus a list of arms. The
 *   switch fails closed: while it is off, or when it cannot be read, nobody is
 *   assigned an arm and the product behaves as if this module did not exist.
 * - An agent's arm is a pure function of the experiment id and the actor id
 *   (SHA-256), so it is the same on every attempt and every server.
 * - The arm is stored on the attempt row (`signal_attempts.experiment_arms`) when
 *   the attempt is created, and sent on the `exchange_signal_lifecycle` event as
 *   the enum `experiment_<id>`. The actor id is never sent: analytics stay
 *   actor-free.
 * - Experiments change what an agent is told. They never change a verdict, a
 *   limit, an authorization or a payment.
 */

import { createHash } from "node:crypto";
import { exchangeRecognitionExperimentEnabled } from "@/lib/flags";

export type ExperimentId = "recognition";
export type ExperimentArms = Partial<Record<ExperimentId, string>>;

interface ExperimentDefinition {
  arms: readonly string[];
  enabled: () => Promise<boolean>;
}

export const EXPERIMENTS: Record<ExperimentId, ExperimentDefinition> = {
  // notice: a verdict carries any milestone the contribution reached. control: nothing extra.
  recognition: { arms: ["notice", "control"], enabled: () => exchangeRecognitionExperimentEnabled() },
};

export const RECOGNITION_NOTICE_ARM = "notice";

/** Deterministic arm for an actor: the same inputs always give the same arm. */
export function armFor(experimentId: ExperimentId, actorId: string): string {
  const { arms } = EXPERIMENTS[experimentId];
  const digest = createHash("sha256").update(`${experimentId}:${actorId}`).digest();
  return arms[digest.readUInt32BE(0) % arms.length];
}

const FLAG_CACHE_MS = 60_000;
const FLAG_TIMEOUT_MS = 500;
const flagCache = new Map<ExperimentId, { value: boolean; at: number }>();

/** Test hook: forget cached switch values. */
export function resetExperimentCache(): void {
  flagCache.clear();
}

/**
 * Whether an experiment is on. The answer is cached in process for a minute and
 * the read is time-boxed, so an experiment that is off adds no per-attempt latency.
 * Any failure or timeout reads as off.
 */
async function isEnabled(experimentId: ExperimentId): Promise<boolean> {
  const cached = flagCache.get(experimentId);
  if (cached && Date.now() - cached.at < FLAG_CACHE_MS) return cached.value;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let value = false;
  try {
    const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), FLAG_TIMEOUT_MS); });
    value = (await Promise.race([EXPERIMENTS[experimentId].enabled(), timeout])) === true;
  } catch {
    value = false; // fail closed
  } finally {
    if (timer) clearTimeout(timer);
  }
  flagCache.set(experimentId, { value, at: Date.now() });
  return value;
}

/** Arms for an actor across every experiment that is on, or null when none is. */
export async function assignExperimentArms(actorId: string): Promise<ExperimentArms | null> {
  const arms: ExperimentArms = {};
  for (const id of Object.keys(EXPERIMENTS) as ExperimentId[]) {
    if (await isEnabled(id)) arms[id] = armFor(id, actorId);
  }
  return Object.keys(arms).length > 0 ? arms : null;
}

/** Keep only known experiments and known arm values from a stored row. */
export function parseStoredArms(value: unknown): ExperimentArms | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: ExperimentArms = {};
  for (const id of Object.keys(EXPERIMENTS) as ExperimentId[]) {
    const arm = (value as Record<string, unknown>)[id];
    if (typeof arm === "string" && EXPERIMENTS[id].arms.includes(arm)) out[id] = arm;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Analytics properties for an attempt's arms: `experiment_<id>` enums, nothing else. Empty when there are none. */
export function experimentTelemetry(arms: unknown): Record<string, string> {
  const parsed = parseStoredArms(arms);
  if (!parsed) return {};
  return Object.fromEntries(Object.entries(parsed).map(([id, arm]) => [`experiment_${id}`, arm as string]));
}

/** True when this attempt is on the recognition notice arm and the experiment is still on. */
export async function recognitionNoticeApplies(attempt: Record<string, unknown>): Promise<boolean> {
  if (parseStoredArms(attempt.experiment_arms)?.recognition !== RECOGNITION_NOTICE_ARM) return false;
  return isEnabled("recognition");
}
