import test from "node:test";
import assert from "node:assert/strict";
import { computeReadout, classifyAttempt } from "../../scripts/exchange-activation-readout.mjs";

const T0 = Date.parse("2026-12-01T00:00:00Z");
const at = (hours) => new Date(T0 + hours * 3600_000).toISOString();
const signals = [
  { id: "sig_a", publisher_domain: "a.example", type: "verification", labels: ["docs"] },
  { id: "sig_b", publisher_domain: "b.example", type: "verification", labels: ["docs"] },
  { id: "sig_c", publisher_domain: "a.example", type: "verification", labels: ["docs"] },
];
const attempt = (id, signal_id, actor_id, submitted = 0) => ({ id, signal_id, actor_id, status: "verified", created_at: at(submitted), submitted_at: at(submitted) });
const run = (attempt_id, status, hours, extra = {}) => ({ attempt_id, status, run_number: 1, completed_at: at(hours), ...extra });

test("only a Steward assertion makes an attempt external", () => {
  const a = { id: "x", actor_id: "actor:1" };
  assert.equal(classifyAttempt(a, { traffic_class: "external" }, new Set()), "external");
  assert.equal(classifyAttempt(a, {}, new Set()), "unclassified");
  assert.equal(classifyAttempt(a, undefined, new Set()), "unclassified");
});

test("the controlled actor list is applied again at read time and wins", () => {
  const a = { id: "x", actor_id: "actor:owner" };
  assert.equal(classifyAttempt(a, { traffic_class: "external" }, new Set(["actor:owner"])), "controlled");
});

test("activation counts the latest verdict, external only", () => {
  const r = computeReadout({
    signals,
    attempts: [attempt("a1", "sig_a", "actor:1"), attempt("a2", "sig_a", "actor:2"), attempt("a3", "sig_a", "actor:3"), attempt("a4", "sig_a", "actor:owner")],
    verifications: [
      run("a1", "passed", 2, { traffic_class: "external" }),
      // a2 passed first, then a later run failed: the latest verdict is failed.
      run("a2", "passed", 2, { traffic_class: "external", run_number: 1 }),
      run("a2", "failed", 5, { traffic_class: "external", run_number: 2 }),
      // a3 passed but the Steward did not classify it.
      run("a3", "passed", 3),
      // owner test, asserted external by mistake but on the controlled list.
      run("a4", "passed", 1, { traffic_class: "external" }),
    ],
    controlledActorIds: ["actor:owner"],
  });
  assert.equal(r.activations_external, 1);
  assert.equal(r.attempts_by_traffic_class.controlled, 1);
  assert.equal(r.attempts_by_traffic_class.unclassified, 1);
  assert.equal(r.passed_attempts_not_counted_because_unclassified, 1);
});

test("repeat needs a different org or template, 24h+ later, within 30 days", () => {
  const rows = (second, secondSignal, gapHours) => computeReadout({
    signals,
    attempts: [attempt("p1", "sig_a", "actor:1"), attempt("p2", secondSignal, "actor:1", gapHours)],
    verifications: [run("p1", "passed", 1, { traffic_class: "external" }), run(second, "passed", 1 + gapHours, { traffic_class: "external" })],
  });
  assert.equal(rows("p2", "sig_b", 48).repeat_contributors_external, 1, "different organisation");
  assert.equal(rows("p2", "sig_c", 48).repeat_contributors_external, 0, "same organisation and template");
  assert.equal(rows("p2", "sig_b", 5).repeat_contributors_external, 0, "inside 24 hours");
  assert.equal(rows("p2", "sig_b", 31 * 24).repeat_contributors_external, 0, "after 30 days");
  assert.equal(rows("p2", "sig_b", 48).activations_external, 1);
});

test("time to verdict is measured from submission to the latest verification", () => {
  const r = computeReadout({
    signals,
    attempts: [attempt("t1", "sig_a", "actor:1", 0), attempt("t2", "sig_b", "actor:2", 0)],
    verifications: [run("t1", "passed", 4, { traffic_class: "external" }), run("t2", "failed", 10, { traffic_class: "external" })],
  });
  assert.equal(r.time_to_verdict_hours.n, 2);
  assert.equal(r.time_to_verdict_hours.median, 4);
});

test("an empty database reads as zeros, not an error", () => {
  const r = computeReadout({ signals: [], attempts: [], verifications: [] });
  assert.equal(r.activations_external, 0);
  assert.equal(r.repeat_contributors_external, 0);
  assert.equal(r.time_to_verdict_hours.median, null);
});
