import test from "node:test";
import assert from "node:assert/strict";
import { computeExperimentReadout, MIN_EXTERNAL_ACTIVATIONS } from "../../scripts/exchange-experiment-readout.mjs";

const T0 = Date.parse("2026-12-01T00:00:00Z");
const at = (hours) => new Date(T0 + hours * 3600_000).toISOString();
const signals = [
  { id: "sig_a", publisher_domain: "a.example", type: "verification", labels: ["docs"] },
  { id: "sig_b", publisher_domain: "b.example", type: "verification", labels: ["docs"] },
];

/** `n` agents in an arm, each with one external passed attempt; the first `repeats` also pass a second one 2 days later. */
function arm(name, n, { repeats = 0, prefix = name } = {}) {
  const attempts = [];
  const verifications = [];
  for (let i = 0; i < n; i++) {
    const actor = `actor:${prefix}${i}`;
    const first = { id: `${prefix}-${i}-1`, signal_id: "sig_a", actor_id: actor, status: "verified", submitted_at: at(0), experiment_arms: { recognition: name } };
    attempts.push(first);
    verifications.push({ attempt_id: first.id, status: "passed", run_number: 1, completed_at: at(1), traffic_class: "external" });
    if (i < repeats) {
      const second = { id: `${prefix}-${i}-2`, signal_id: "sig_b", actor_id: actor, status: "verified", submitted_at: at(48), experiment_arms: { recognition: name } };
      attempts.push(second);
      verifications.push({ attempt_id: second.id, status: "passed", run_number: 1, completed_at: at(49), traffic_class: "external" });
    }
  }
  return { attempts, verifications };
}
const merge = (...parts) => ({ attempts: parts.flatMap((p) => p.attempts), verifications: parts.flatMap((p) => p.verifications) });
const armResult = (readout, name) => readout.arms.find((a) => a.arm === name);

test("an arm with fewer than 30 external activations reports no result and no rates", () => {
  const rows = merge(arm("notice", MIN_EXTERNAL_ACTIVATIONS - 1, { repeats: 5 }), arm("control", 40, { repeats: 4 }));
  const out = computeExperimentReadout({ ...rows, signals });
  assert.equal(armResult(out, "notice").result, "no result");
  assert.equal(armResult(out, "notice").external_activations, 29);
  assert.equal("activation_rate" in armResult(out, "notice"), false);
  assert.equal("repeat_rate" in armResult(out, "notice"), false);
  assert.equal(armResult(out, "control").result, "reported");
});

test("at 30 external activations an arm reports activation and repeat rates", () => {
  const rows = merge(arm("notice", 30, { repeats: 6 }), arm("control", 30, { repeats: 3 }));
  const out = computeExperimentReadout({ ...rows, signals });
  assert.equal(armResult(out, "notice").result, "reported");
  assert.equal(armResult(out, "notice").external_activations, 30);
  assert.equal(armResult(out, "notice").activation_rate, 1);
  assert.equal(armResult(out, "notice").repeat_rate, 0.2);
  assert.equal(armResult(out, "control").repeat_rate, 0.1);
});

test("controlled and unclassified traffic is not counted as external", () => {
  const base = arm("notice", 30);
  const extra = arm("notice", 5, { prefix: "ctl" });
  extra.verifications.forEach((v) => { v.traffic_class = "controlled"; });
  const listed = arm("notice", 5, { prefix: "listed" });
  const unclassified = arm("notice", 5, { prefix: "unc" });
  unclassified.verifications.forEach((v) => { delete v.traffic_class; });
  const out = computeExperimentReadout({
    ...merge(base, extra, listed, unclassified, arm("control", 30)),
    signals,
    controlledActorIds: Array.from({ length: 5 }, (_, i) => `actor:listed${i}`),
  });
  assert.equal(armResult(out, "notice").external_activations, 30);
  assert.equal(armResult(out, "notice").agents, 40); // the five on the controlled list are not agents
});

test("attempts made while the experiment was off belong to no arm", () => {
  const rows = merge(arm("notice", 30), arm("control", 30));
  rows.attempts.push({ id: "off-1", signal_id: "sig_a", actor_id: "actor:off", status: "verified", submitted_at: at(0) });
  rows.verifications.push({ attempt_id: "off-1", status: "passed", run_number: 1, completed_at: at(1), traffic_class: "external" });
  const out = computeExperimentReadout({ ...rows, signals });
  assert.equal(armResult(out, "notice").external_activations, 30);
  assert.equal(armResult(out, "control").external_activations, 30);
});

test("an unknown experiment is an error", () => {
  assert.throws(() => computeExperimentReadout({ experiment: "nope", attempts: [], verifications: [], signals }), /Unknown experiment/);
});

test("an agent's arm, from its first attempt that has one, applies to all of its attempts", () => {
  const rows = merge(arm("notice", 30, { repeats: 3 }), arm("control", 30));
  // Strip the arm from the first attempt of the three repeaters: their second attempt still carries it.
  for (const a of rows.attempts) if (/^notice-[012]-1$/.test(a.id)) delete a.experiment_arms;
  const out = computeExperimentReadout({ ...rows, signals });
  assert.equal(armResult(out, "notice").external_activations, 30);
  assert.equal(armResult(out, "notice").repeat_rate, 0.1);
});
