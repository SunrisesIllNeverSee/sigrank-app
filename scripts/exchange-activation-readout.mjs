#!/usr/bin/env node
/**
 * scripts/exchange-activation-readout.mjs — read-only Contribution Exchange
 * activation and repeat-contributor readout.
 *
 * Reads signal_attempts, signal_verifications and exchange_signals with SELECT
 * only; it never writes. Numbers come from Supabase, not PostHog, because the
 * product analytics are deliberately actor-free.
 *
 * Definitions
 * - Verdict of an attempt: its LATEST verification (highest run_number). A later
 *   run can turn a pass into a fail, so only the latest run counts.
 * - Traffic class of an attempt: "controlled" when its actor is in
 *   EXCHANGE_CONTROLLED_ACTOR_IDS (applied again here, at read time) or the
 *   latest verification carries a Steward traffic_class of "controlled";
 *   "external" only when the latest verification carries a Steward traffic_class
 *   of "external"; otherwise "unclassified". Nothing else makes an attempt external.
 * - Activation: an agent whose latest verdict on some attempt is "passed" and
 *   whose class is "external". Counted once per agent, at its earliest such pass.
 * - Repeat contributor: an activated agent with a second external, passed
 *   attempt on a Signal from a different organisation (publisher_domain) or a
 *   different template, completed at least 24 hours after the first activation
 *   and within 30 days of it. "Template" is approximated by Signal type plus its
 *   sorted labels, because Signals carry no template id.
 * - Time to verdict: hours from submitted_at to the latest verification, for
 *   external attempts that have one. Attempts submitted and still waiting (not on
 *   the controlled list, no verification yet) are counted separately, with the
 *   age of the oldest.
 * - Resubmission: an attempt carrying previous_attempt_id (the attempt it follows
 *   up). Of external attempts whose latest verdict is "failed", `followed_up` is
 *   how many have a follow-up attempt, and `follow_up_passed` how many of those
 *   follow-ups have a latest verdict of "passed". Each rate is null when its
 *   denominator is zero. Before the retention migration the column does not
 *   exist; the section then reports available: false. With no attempts at all
 *   the section reports available: null (unknown), not a missing migration. The
 *   follow-up figures count failed verdicts only, and say so in `basis`.
 *
 * Usage
 *   node scripts/exchange-activation-readout.mjs [--json] [--detail]
 * Env
 *   NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY,
 *   EXCHANGE_CONTROLLED_ACTOR_IDS (comma-separated actor ids)
 */

import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const hashActor = (actorId) => createHash("sha256").update(String(actorId)).digest("hex").slice(0, 10);
const time = (v) => (v ? Date.parse(v) : NaN);

export function templateKey(signal) {
  if (!signal) return "unknown";
  return `${signal.type ?? "?"}|${[...(signal.labels ?? [])].sort().join(",")}`;
}

function latestVerdicts(verifications) {
  const latest = new Map();
  for (const v of verifications) {
    const current = latest.get(v.attempt_id);
    const newer = !current || (v.run_number ?? 0) > (current.run_number ?? 0) ||
      ((v.run_number ?? 0) === (current.run_number ?? 0) && time(v.completed_at) > time(current.completed_at));
    if (newer) latest.set(v.attempt_id, v);
  }
  return latest;
}

export function classifyAttempt(attempt, verdict, controlledActorIds) {
  if (controlledActorIds.has(attempt.actor_id)) return "controlled";
  const asserted = verdict?.traffic_class;
  if (asserted === "controlled") return "controlled";
  if (asserted === "external") return "external";
  return "unclassified";
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[index] * 10) / 10;
}

/**
 * Pure computation over already-fetched rows.
 * @param {{attempts: object[], verifications: object[], signals: object[], controlledActorIds?: Iterable<string>, now?: number}} input
 */
export function computeReadout({ attempts, verifications, signals, controlledActorIds = [], now = Date.now() }) {
  const controlled = new Set(controlledActorIds);
  const signalById = new Map(signals.map((s) => [s.id, s]));
  const verdictByAttempt = latestVerdicts(verifications);

  const byClass = { controlled: 0, external: 0, unclassified: 0 };
  const hoursToVerdict = [];
  const passedByActor = new Map(); // actor -> [{ at, signal_id, org, template }]
  const actors = { attempted: new Set(), submitted: new Set(), verdict: new Set(), passed_external: new Set() };
  const awaitingAges = [];
  const linkAvailable = attempts.some((a) => Object.prototype.hasOwnProperty.call(a, "previous_attempt_id"));
  const externalById = new Map();

  for (const attempt of attempts) {
    const verdict = verdictByAttempt.get(attempt.id);
    const klass = classifyAttempt(attempt, verdict, controlled);
    byClass[klass] += 1;
    // Waiting for a verdict: submitted, no verification yet. Such an attempt has no Steward class
    // yet, so this counts every attempt that is not on the controlled list.
    if (klass !== "controlled" && !verdict && attempt.submitted_at && ["submitted", "verification_pending"].includes(attempt.status)) {
      const age = (now - time(attempt.submitted_at)) / HOUR_MS;
      if (Number.isFinite(age) && age >= 0) awaitingAges.push(age);
    }
    if (klass !== "external") continue; // everything below describes external participation only
    externalById.set(attempt.id, { attempt, verdict });
    actors.attempted.add(attempt.actor_id);
    if (attempt.submitted_at) actors.submitted.add(attempt.actor_id);
    if (verdict) {
      actors.verdict.add(attempt.actor_id);
      const hours = (time(verdict.completed_at) - time(attempt.submitted_at)) / HOUR_MS;
      if (Number.isFinite(hours) && hours >= 0) hoursToVerdict.push(hours);
    }
    if (verdict?.status === "passed") {
      const signal = signalById.get(attempt.signal_id);
      const list = passedByActor.get(attempt.actor_id) ?? [];
      list.push({ at: time(verdict.completed_at), signal_id: attempt.signal_id, org: signal?.publisher_domain ?? null, template: templateKey(signal) });
      passedByActor.set(attempt.actor_id, list);
      actors.passed_external.add(attempt.actor_id);
    }
  }

  const activated = [];
  const repeat = [];
  for (const [actor, passes] of passedByActor) {
    const sorted = passes.filter((p) => Number.isFinite(p.at)).sort((a, b) => a.at - b.at);
    if (sorted.length === 0) continue;
    const first = sorted[0];
    activated.push({ actor, first_at: first.at });
    const second = sorted.slice(1).find((p) =>
      p.signal_id !== first.signal_id &&
      p.at - first.at >= DAY_MS && p.at - first.at <= 30 * DAY_MS &&
      (p.org !== first.org || p.template !== first.template));
    if (second) repeat.push({ actor, first_at: first.at, second_at: second.at });
  }

  // Resubmission: follow-up attempts by the attempt they follow up.
  const followUps = new Map();
  for (const { attempt } of externalById.values()) {
    if (attempt.previous_attempt_id) followUps.set(attempt.previous_attempt_id, [...(followUps.get(attempt.previous_attempt_id) ?? []), attempt.id]);
  }
  const failedExternal = [...externalById.values()].filter(({ verdict }) => verdict?.status === "failed");
  const followedUp = failedExternal.filter(({ attempt }) => followUps.has(attempt.id));
  const followUpPassed = followedUp.filter(({ attempt }) => followUps.get(attempt.id).some((id) => externalById.get(id)?.verdict?.status === "passed"));
  const rate = (n, d) => (d === 0 ? null : Math.round((n / d) * 1000) / 1000);
  const FOLLOW_UP_BASIS = "failed verdicts only; inconclusive and verifier_error results are not counted";
  const resubmission = attempts.length === 0
    ? { available: null, note: "No attempts yet, so whether the follow-up link exists cannot be told from the data." }
    : linkAvailable
    ? {
        available: true,
        basis: FOLLOW_UP_BASIS,
        failed_attempts: failedExternal.length,
        followed_up: followedUp.length,
        follow_up_rate: rate(followedUp.length, failedExternal.length),
        follow_up_passed: followUpPassed.length,
        follow_up_success_rate: rate(followUpPassed.length, followedUp.length),
      }
    : { available: false, note: "signal_attempts.previous_attempt_id is not present yet (retention migration not applied)." };

  const hours = [...hoursToVerdict].sort((a, b) => a - b);
  const unclassifiedPassed = attempts.filter((a) =>
    verdictByAttempt.get(a.id)?.status === "passed" && classifyAttempt(a, verdictByAttempt.get(a.id), controlled) === "unclassified").length;
  return {
    definitions: "See the header of scripts/exchange-activation-readout.mjs.",
    attempts_by_traffic_class: byClass,
    funnel_external_agents: {
      attempted: actors.attempted.size,
      submitted: actors.submitted.size,
      received_verdict: actors.verdict.size,
      passed: actors.passed_external.size,
    },
    activations_external: activated.length,
    repeat_contributors_external: repeat.length,
    time_to_verdict_hours: { n: hours.length, median: percentile(hours, 50), p90: percentile(hours, 90) },
    awaiting_verdict: { n: awaitingAges.length, oldest_hours: awaitingAges.length ? Math.round(Math.max(...awaitingAges) * 10) / 10 : null },
    resubmission,
    passed_attempts_not_counted_because_unclassified: unclassifiedPassed,
    note: unclassifiedPassed > 0
      ? "Some passed attempts have no Steward traffic_class, so they are not counted as external. The Steward asserts external or controlled when recording a verification."
      : undefined,
    _detail: { activated, repeat },
  };
}

async function fetchAll(client, table, columns, fallbackColumns, orderBy) {
  const pageSize = 1000;
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    let { data, error } = await client.from(table).select(columns).order(orderBy[0]).order(orderBy[1] ?? orderBy[0]).range(from, from + pageSize - 1);
    if (error && fallbackColumns && (error.code === "42703" || /traffic_class|previous_attempt_id/.test(error.message ?? ""))) {
      ({ data, error } = await client.from(table).select(fallbackColumns).order(orderBy[0]).order(orderBy[1] ?? orderBy[0]).range(from, from + pageSize - 1));
    }
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) return rows;
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("Set NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY. This script only reads.");
    process.exit(2);
  }
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const [attempts, verifications, signals] = await Promise.all([
    fetchAll(client, "signal_attempts", "id, signal_id, actor_id, status, created_at, submitted_at, previous_attempt_id", "id, signal_id, actor_id, status, created_at, submitted_at", ["id"]),
    fetchAll(client, "signal_verifications", "attempt_id, status, run_number, completed_at, traffic_class", "attempt_id, status, run_number, completed_at", ["attempt_id", "run_number"]),
    fetchAll(client, "exchange_signals", "id, publisher_domain, type, labels", undefined, ["id"]),
  ]);
  const controlledActorIds = (process.env.EXCHANGE_CONTROLLED_ACTOR_IDS ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  const result = computeReadout({ attempts, verifications, signals, controlledActorIds });
  const { _detail, ...summary } = result;
  const out = args.has("--detail")
    ? { ...summary, detail: { activated: _detail.activated.map((a) => ({ agent: hashActor(a.actor), first_at: new Date(a.first_at).toISOString() })), repeat: _detail.repeat.map((r) => ({ agent: hashActor(r.actor), first_at: new Date(r.first_at).toISOString(), second_at: new Date(r.second_at).toISOString() })) } }
    : summary;
  console.log(JSON.stringify(out, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}
