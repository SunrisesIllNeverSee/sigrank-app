import "server-only";

/**
 * lib/exchange/signal-telemetry.ts — Signal lifecycle analytics.
 *
 * One PostHog event, `exchange_signal_lifecycle`, with a `stage` property, so a
 * funnel can separate each step: a published Signal, a started attempt, a
 * submission, a Steward verification and a linked proposal. Only a Steward
 * verification with outcome `passed` sets `accepted: true`; an HTTP success,
 * a submission or a proposal never counts as an accepted contribution.
 *
 * A repeated passed verification of the same attempt is sent with
 * `accepted: false` and `repeat: true`, so each attempt counts once.
 *
 * `traffic_class` keeps our own controlled runs out of adoption numbers:
 * - `controlled`: the actor is listed in EXCHANGE_CONTROLLED_ACTOR_IDS
 *   (comma-separated; the list always wins), or the Steward marked the
 *   verification as controlled.
 * - `external`: the Steward marked the verification as external.
 * - `unclassified`: neither. Funnels should classify an attempt by its
 *   `verification_recorded` event and join the other stages on `attempt_id`.
 * `signal_published` describes published inventory, not participation.
 *
 * Properties are Signal, attempt, verification and proposal ids, the publisher
 * domain (public) and enums, including `experiment_<id>` arm names when an
 * experiment is on. Never actor ids, submission bodies or keys.
 * Best-effort: never throws, so analytics cannot fail the request it describes.
 */

import { captureServer } from "@/lib/infra/posthog/server";
import { experimentTelemetry } from "./experiments";

export type SignalLifecycleStage =
  | "signal_published"
  | "attempt_started"
  | "attempt_submitted"
  | "submission_validated"
  | "verification_recorded"
  | "proposal_linked";

export type SignalTrafficClass = "controlled" | "external" | "unclassified";

export function controlledActorIds(): Set<string> {
  return new Set(
    (process.env.EXCHANGE_CONTROLLED_ACTOR_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

/**
 * One rule for "is this attempt our own test run", shared by the Signal page's
 * public credit and the contributor portfolio: the actor is on the configured
 * controlled list, or the attempt's latest verification run (highest run_number,
 * whatever its status) was classed controlled by the Steward. Using the latest run
 * of any status means a later reclassification always wins, so the two public
 * surfaces cannot show the same contribution differently.
 */
export function isControlledAttempt(actorId: string | null | undefined, latestRunTrafficClass: unknown): boolean {
  return !!(actorId && controlledActorIds().has(actorId)) || latestRunTrafficClass === "controlled";
}

/** The run with the highest run_number, or null. */
export function latestRun<T extends { run_number?: number | null }>(runs: Iterable<T>): T | null {
  let best: T | null = null;
  for (const r of runs) if (!best || (r.run_number ?? 0) > (best.run_number ?? 0)) best = r;
  return best;
}

/** The configured controlled-actor list wins; otherwise a Steward's explicit classification applies. */
export function signalTrafficClass(actorId?: string | null, stewardAssertion?: unknown): SignalTrafficClass {
  if (actorId && controlledActorIds().has(actorId)) return "controlled";
  if (stewardAssertion === "controlled" || stewardAssertion === "external") return stewardAssertion;
  return "unclassified";
}

export async function recordSignalLifecycle(
  stage: SignalLifecycleStage,
  properties: {
    signal_id?: string | null;
    signal_revision?: number | null;
    attempt_id?: string | null;
    verification_id?: string | null;
    proposal_id?: string | null;
    publisher_domain?: string | null;
    outcome?: string | null;
    run_number?: number | null;
    /** True when this attempt already had a passed verification. */
    repeat?: boolean;
    traffic_class: SignalTrafficClass;
    /** The attempt's stored experiment arms. Sent as `experiment_<id>` enums, only when there are any. */
    experiment_arms?: unknown;
  },
): Promise<void> {
  try {
    const { experiment_arms, ...rest } = properties;
    await captureServer("exchange-signals", "exchange_signal_lifecycle", {
      stage,
      ...rest,
      ...experimentTelemetry(experiment_arms),
      accepted: stage === "verification_recorded" && properties.outcome === "passed" && properties.repeat !== true,
      $process_person_profile: false,
    });
  } catch {
    // Analytics must never fail the request it describes.
  }
}
