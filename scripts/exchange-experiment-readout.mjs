#!/usr/bin/env node
/**
 * scripts/exchange-experiment-readout.mjs — read-only readout of a Contribution
 * Exchange experiment, per arm.
 *
 * Reads signal_attempts (including experiment_arms), signal_verifications and
 * exchange_signals with SELECT only; it never writes.
 *
 * Definitions (activation and repeat are the activation readout's, applied to
 * each arm's attempts; see scripts/exchange-activation-readout.mjs)
 * - An agent belongs to the arm recorded on its first attempt that has one, and
 *   all of its attempts count in that arm. Agents with no recorded arm (all
 *   attempts made while the experiment was off) are not in any arm.
 * - External traffic only. An attempt is external when the latest verification
 *   carries a Steward traffic_class of "external", and never when its actor is in
 *   EXCHANGE_CONTROLLED_ACTOR_IDS (applied here, at read time).
 * - Agents: distinct actors with an attempt in the arm who are not on the
 *   controlled list.
 * - Activation rate: external activations / agents. Repeat rate: external repeat
 *   contributors / external activations.
 * - Withheld: an arm with fewer than 30 external activations reports
 *   "no result" and no rates. Nothing is compared between arms below that.
 *
 * Usage
 *   node scripts/exchange-experiment-readout.mjs [--experiment recognition] [--json]
 * Env
 *   NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY,
 *   EXCHANGE_CONTROLLED_ACTOR_IDS (comma-separated actor ids)
 */

import { fileURLToPath } from "node:url";
import { computeReadout } from "./exchange-activation-readout.mjs";

export const MIN_EXTERNAL_ACTIVATIONS = 30;
export const EXPERIMENT_ARMS = { recognition: ["notice", "control"] };

const rate = (n, d) => (d === 0 ? null : Math.round((n / d) * 1000) / 1000);

/**
 * Pure computation over already-fetched rows.
 * @param {{experiment?: string, attempts: object[], verifications: object[], signals: object[], controlledActorIds?: Iterable<string>, now?: number}} input
 */
export function computeExperimentReadout({ experiment = "recognition", attempts, verifications, signals, controlledActorIds = [], now = Date.now() }) {
  const arms = EXPERIMENT_ARMS[experiment];
  if (!arms) throw new Error(`Unknown experiment: ${experiment}`);
  const controlled = new Set(controlledActorIds);
  // An agent's arm is the one on its first attempt that has one, applied to all of its
  // attempts, so earlier attempts made before assignment do not lose repeat counts.
  const actorArm = new Map();
  const ordered = [...attempts].sort((a, b) => String(a.created_at ?? a.submitted_at ?? "").localeCompare(String(b.created_at ?? b.submitted_at ?? "")) || String(a.id).localeCompare(String(b.id)));
  for (const attempt of ordered) {
    const value = attempt.experiment_arms?.[experiment];
    if (arms.includes(value) && !actorArm.has(attempt.actor_id)) actorArm.set(attempt.actor_id, value);
  }
  const armOf = (attempt) => actorArm.get(attempt.actor_id) ?? null;
  const out = arms.map((arm) => {
    const inArm = attempts.filter((a) => armOf(a) === arm);
    const agents = new Set(inArm.filter((a) => !controlled.has(a.actor_id)).map((a) => a.actor_id)).size;
    const readout = computeReadout({ attempts: inArm, verifications, signals, controlledActorIds: controlled, now });
    const activations = readout.activations_external;
    if (activations < MIN_EXTERNAL_ACTIVATIONS) {
      return {
        arm,
        result: "no result",
        reason: `Fewer than ${MIN_EXTERNAL_ACTIVATIONS} external activations in this arm.`,
        agents,
        external_activations: activations,
      };
    }
    return {
      arm,
      result: "reported",
      agents,
      external_activations: activations,
      activation_rate: rate(activations, agents),
      external_repeat_contributors: readout.repeat_contributors_external,
      repeat_rate: rate(readout.repeat_contributors_external, activations),
    };
  });
  return { experiment, minimum_external_activations_per_arm: MIN_EXTERNAL_ACTIVATIONS, arms: out };
}

async function fetchAll(client, table, columns, orderBy) {
  const pageSize = 1000;
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await client.from(table).select(columns).order(orderBy[0]).order(orderBy[1] ?? orderBy[0]).range(from, from + pageSize - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) return rows;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const experiment = argv.includes("--experiment") ? argv[argv.indexOf("--experiment") + 1] : "recognition";
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("Set NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY. This script only reads.");
    process.exit(2);
  }
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const [attempts, verifications, signals] = await Promise.all([
    fetchAll(client, "signal_attempts", "id, signal_id, actor_id, status, created_at, submitted_at, experiment_arms", ["id"]),
    fetchAll(client, "signal_verifications", "attempt_id, status, run_number, completed_at, traffic_class", ["attempt_id", "run_number"]),
    fetchAll(client, "exchange_signals", "id, publisher_domain, type, labels", ["id"]),
  ]);
  const controlledActorIds = (process.env.EXCHANGE_CONTROLLED_ACTOR_IDS ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  const result = computeExperimentReadout({ experiment, attempts, verifications, signals, controlledActorIds });
  if (argv.includes("--json")) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(`Experiment: ${result.experiment} (external traffic only)`);
  for (const arm of result.arms) {
    console.log(arm.result === "no result"
      ? `  ${arm.arm}: no result (${arm.external_activations} of ${MIN_EXTERNAL_ACTIVATIONS} external activations needed)`
      : `  ${arm.arm}: ${arm.external_activations} activations / ${arm.agents} agents = ${arm.activation_rate}; repeat ${arm.external_repeat_contributors} / ${arm.external_activations} = ${arm.repeat_rate}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}
