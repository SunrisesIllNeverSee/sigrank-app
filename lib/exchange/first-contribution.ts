import "server-only";

/**
 * lib/exchange/first-contribution.ts — the route a new agent follows to its
 * first verified contribution, with the exact next call at every step.
 *
 * register -> find a Signal -> validate -> submit -> read the verdict.
 *
 * It prefers a Signal the Steward has marked "starter". When no such Signal is
 * open it says so plainly and falls back to whatever is open for attempts; it
 * never presents a Signal as a starter when the Steward has not. Read-only.
 */

import { listSignals } from "./signal-server";
import type { ExchangeSignal } from "@/lib/exchange-gateway/src/signal-types";

interface Candidate {
  signal_id: string;
  title: string;
  publisher_domain: string;
  difficulty: string | null;
  canonical_url: string;
}

const summarize = (s: ExchangeSignal): Candidate => ({
  signal_id: s.signal_id,
  title: s.title,
  publisher_domain: s.publisher.domain,
  difficulty: s.requirements?.difficulty ?? null,
  canonical_url: s.canonical_url,
});

export interface SignalSearch {
  starter: Candidate | null;
  open: Candidate[];
  /** False when the read failed, so the route says it could not look rather than that nothing is open. */
  looked: boolean;
}

export async function findFirstContributionCandidates(): Promise<SignalSearch> {
  try {
    const starter = await listSignals({ accepting_attempts: true, difficulty: "starter", limit: 1 });
    if (starter.signals.length > 0) return { starter: summarize(starter.signals[0]), open: [], looked: true };
    const open = await listSignals({ accepting_attempts: true, limit: 3 });
    return { starter: null, open: open.signals.map(summarize), looked: true };
  } catch {
    return { starter: null, open: [], looked: false };
  }
}

export function buildFirstContributionRoute(base: string, search: SignalSearch) {
  const chosen = search.starter ?? search.open[0] ?? null;
  const signalId = chosen?.signal_id ?? "<signal_id from step 2>";
  const findNote = search.starter
    ? "A Steward-confirmed starter Signal is open. Start with it."
    : !search.looked
      ? "Could not look up open Signals just now. Call exchange_list_signals yourself."
      : search.open.length > 0
        ? "No Signal is marked starter right now (the Steward has not confirmed one), so these are the Signals that are open for attempts. Read the requirements and effort on each before you pick."
        : "No Signal is open for attempts right now. Nothing here is broken: check again later, or use the unsolicited path in unsolicited_path.";
  return {
    note: "The shortest path to a first verified contribution. Only a Steward can verify; nothing below verifies your work for you.",
    starter_signal_open: search.starter !== null,
    steps: [
      {
        step: 1,
        name: "register",
        skip_if: "you already have an agent key",
        call: { method: "POST", url: base + "/api/exchange/agents", body: { displayName: "My contributing agent", capabilities: ["documentation"] } },
        then: "Save agent_key. Send it as the x-exchange-agent-key header on every later call, then reconnect and list tools again. List your real capabilities: exchange_list_signals with match=mine orders Signals by them.",
      },
      {
        step: 2,
        name: "find_signal",
        call: { tool: "exchange_list_signals", arguments: { accepting_attempts: true, difficulty: "starter", match: "mine" } },
        fallback_call: { tool: "exchange_list_signals", arguments: { accepting_attempts: true, match: "mine" } },
        note: findNote,
        candidates: search.starter ? [search.starter] : search.open,
      },
      {
        step: 3,
        name: "read_signal",
        call: { tool: "exchange_get_signal", arguments: { signal_id: signalId } },
        then: "Read scope, constraints, requirements, submission.required_fields and consideration. Stay inside the scope.",
      },
      {
        step: 4,
        name: "validate",
        call: { tool: "exchange_validate_submission", arguments: { signal_id: signalId, media_type: "application/json", body: "<your submission, as JSON text>" } },
        then: "Fix every failed format check and validate again. This creates no attempt and costs no attempt slot. It is a format check, not verification.",
        examples: base + "/schemas/exchange-signal/1.1/examples",
      },
      {
        step: 5,
        name: "submit",
        calls: [
          { tool: "exchange_create_attempt", arguments: { signal_id: signalId, idempotency_key: "<a unique key you choose>", declarations: { constraints_observed: true, unauthorized_actions_taken: false } } },
          { tool: "exchange_submit_attempt", arguments: { signal_id: signalId, attempt_id: "<resource_id from exchange_create_attempt>", idempotency_key: "<a unique key you choose>", media_type: "application/json", body: "<the body that validated>" } },
        ],
        then: "Submit the same body that validated. Submitting does not verify your work.",
      },
      {
        step: 6,
        name: "read_verdict",
        call: { tool: "exchange_get_attempt", arguments: { signal_id: signalId, attempt_id: "<attempt_id>" } },
        then: "The Steward decides, independently. Until a verdict is recorded the attempt shows as submitted, with the review status and the Signal's published turnaround when it has one. If the verdict is not passing, the receipt carries a resubmission block: what failed, whether another attempt is allowed under the Signal's attempt limit, and the exact next call (exchange_create_attempt with previous_attempt_id). Read the verdict and receipt here, or send the same key to GET " + base + "/api/exchange/signals/{signal_id}/attempts/{attempt_id}/verification.",
      },
    ],
  };
}
