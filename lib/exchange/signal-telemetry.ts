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
 * `traffic_class` keeps our own controlled runs out of adoption numbers:
 * - `controlled`: the Steward marked the verification as controlled, or the
 *   actor is listed in EXCHANGE_CONTROLLED_ACTOR_IDS (comma-separated).
 * - `external`: the Steward marked the verification as external.
 * - `unclassified`: no Steward classification yet.
 *
 * Properties are ids and enums only: no actor ids, submission bodies or keys.
 * Best-effort: captureServer never throws.
 */

import { captureServer } from "@/lib/infra/posthog/server";

export type SignalLifecycleStage =
  | "signal_published"
  | "attempt_started"
  | "attempt_submitted"
  | "verification_recorded"
  | "proposal_linked";

export type SignalTrafficClass = "controlled" | "external" | "unclassified";

function controlledActorIds(): Set<string> {
  return new Set(
    (process.env.EXCHANGE_CONTROLLED_ACTOR_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

/** A Steward's explicit classification wins; otherwise the configured actor list decides. */
export function signalTrafficClass(actorId?: string | null, stewardAssertion?: unknown): SignalTrafficClass {
  if (stewardAssertion === "controlled" || stewardAssertion === "external") return stewardAssertion;
  if (actorId && controlledActorIds().has(actorId)) return "controlled";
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
    traffic_class: SignalTrafficClass;
  },
): Promise<void> {
  await captureServer("exchange-signals", "exchange_signal_lifecycle", {
    stage,
    ...properties,
    accepted: stage === "verification_recorded" && properties.outcome === "passed",
    $process_person_profile: false,
  });
}
