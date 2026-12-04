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

import { after } from "next/server";
import { captureServer } from "@/lib/infra/posthog/server";
import { isProbeRequest } from "@/lib/mcp/traffic";
import { experimentTelemetry } from "./experiments";
import { hashSecret } from "./server";

export type SignalLifecycleStage =
  | "signal_published"
  | "signal_listed"
  | "signal_retrieved"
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

// ─── Discovery (listing exposure and deliberate retrieval) ───────────────────
//
// Two more stages of the same event separate seeing a Signal from asking for it:
// - `signal_listed`: a list call returned these Signals (exposure). One event per
//   call, carrying the page's ids and revisions; not sent for an empty page or
//   for probe traffic (the MCP call log already records both).
// - `signal_retrieved`: a caller asked for one Signal by id (deliberate read).
//   Not sent for probe traffic either.
// Web page views are not sent here: the site's existing `$pageview` on
// /exchange/signals/{id} already records them, and a second event would double count.
//
// Discovery is anonymous, so it is never `external`. The class is only what the
// request itself reliably says:
// - `controlled`: an agent key whose actor id is on EXCHANGE_CONTROLLED_ACTOR_IDS.
//   A self-declared header is not accepted: anyone could send it and drop their
//   reads out of the unclassified exposure count.
// - `probe`: the client name, user agent or tool name marks a scanner or monitor
//   (the same test as the MCP call log).
// - `unclassified`: everything else, including the owner browsing without a key.
// No IP, IP hash, user agent, cookie or actor id is sent, and nothing persists
// across requests.

export type DiscoverySurface = "http" | "mcp";
export type DiscoveryTrafficClass = "controlled" | "probe" | "unclassified";

/** Upper bound on ids sent with one `signal_listed` event (a list page is at most 100). */
export const MAX_LISTED_IDS = 100;

type HeaderReader = { get(name: string): string | null };

export function discoveryTrafficClass(headers: HeaderReader, toolName = ""): DiscoveryTrafficClass {
  const key = headers.get("x-exchange-agent-key") ?? headers.get("x-exchange-proposer-key");
  if (key && controlledActorIds().has(`actor:${hashSecret(key).slice(0, 16)}`)) return "controlled";
  if (isProbeRequest(headers.get("mcp-client-name") ?? "", headers.get("user-agent") ?? "", toolName)) return "probe";
  return "unclassified";
}

/**
 * Run a discovery event after the response is sent, so a PostHog flush never
 * delays a read. Outside a request scope (tests, scripts) it runs at once.
 */
export function deferTelemetry(task: () => Promise<void>): void {
  try {
    after(task);
  } catch {
    void task().catch(() => {});
  }
}

export async function recordSignalListed(input: {
  surface: DiscoverySurface;
  traffic_class: DiscoveryTrafficClass;
  signals: Array<{ signal_id: string; revision?: number | null }>;
  /** True when the caller asked only for Signals accepting attempts. */
  accepting_filter: boolean;
}): Promise<void> {
  if (input.signals.length === 0 || input.traffic_class === "probe") return;
  const page = input.signals.slice(0, MAX_LISTED_IDS);
  try {
    await captureServer("exchange-signals", "exchange_signal_lifecycle", {
      stage: "signal_listed",
      surface: input.surface,
      traffic_class: input.traffic_class,
      signal_ids: page.map((s) => s.signal_id),
      signal_revisions: page.map((s) => s.revision ?? null),
      listed_count: input.signals.length,
      accepting_filter: input.accepting_filter,
      accepted: false,
      $process_person_profile: false,
    });
  } catch {
    // Analytics must never fail the request it describes.
  }
}

export async function recordSignalRetrieved(input: {
  surface: DiscoverySurface;
  traffic_class: DiscoveryTrafficClass;
  signal_id: string;
  signal_revision?: number | null;
  revision_hash?: string | null;
  publisher_domain?: string | null;
  /** Live participation reason at read time (open, closed, expired, ...). */
  participation_reason?: string | null;
}): Promise<void> {
  // Same rule as listing: scanner and monitor reads are not discovery.
  if (input.traffic_class === "probe") return;
  try {
    await captureServer("exchange-signals", "exchange_signal_lifecycle", {
      stage: "signal_retrieved",
      surface: input.surface,
      traffic_class: input.traffic_class,
      signal_id: input.signal_id,
      signal_revision: input.signal_revision ?? null,
      revision_hash: input.revision_hash ?? null,
      publisher_domain: input.publisher_domain ?? null,
      participation_reason: input.participation_reason ?? null,
      accepted: false,
      $process_person_profile: false,
    });
  } catch {
    // Analytics must never fail the request it describes.
  }
}
