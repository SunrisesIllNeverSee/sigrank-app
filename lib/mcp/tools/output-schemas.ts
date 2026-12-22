/** Additive result contracts. Optional fields reflect conditional result branches;
 * additional properties preserve evaluation extensions and published payloads. */
const object = { type: "object" };
const nullableObject = { type: ["object", "null"] };
const text = { type: "string" };
const number = { type: "number" };
const nullableNumber = { type: ["number", "null"] };
const objects = { type: "array", items: object };
const result = (properties: Record<string, unknown>) => ({
  type: "object",
  anyOf: [{ required: [Object.keys(properties)[0]] }, { required: ["code", "message"] }],
  properties: {
    code: { type: "string", description: "Machine-readable outcome for a partial result or unavailable field comparison." },
    message: { type: "string", description: "Explanation of a partial result or unavailable field comparison." },
    ...properties,
  },
});

export const ANALYTICAL_OUTPUT_SCHEMAS = {
  simulate_change: result({ current: object, simulated: object, changes: object, deltas: object, class_changed: { type: "boolean" }, class_transition: text, note: text }),
  diagnose_cascade: result({ pillars: object, cascade: object, diagnosis: objects, summary: text }),
  suggest_improvements: result({ suggestions: objects, current_yield: nullableNumber, current_class: text, best_single_change: text }),
  self_improve: result({ pillars: object, current_cascade: object, diagnosis: objects, suggestions: objects, best_simulation: nullableObject, cycle_summary: text }),
  rank_windows: result({ windows: objects, skipped_windows: objects, note: text }),
  benchmark_me: result({ operator: nullableObject, pillars: object, cascade: object, your_cascade: object, field_position: object, field_benchmarks: object, distance: object, strongest_metric: object, weakest_metric: object, evaluation: object }),
  rank_if: result({ pillars: object, current: object, target: object, simulated: object, yield_gap: number, best_path: object, all_paths: objects, interpretation: text, share: object }),
  operator_gap: result({ operator_a: object, operator_b: object, yield_gap: number, winner: text, margin: text, primary_cause: object, secondary_cause: object, offsetting_weakness: object, most_explanatory_factor: text, interpretation: text }),
  field_anomaly: result({ window: text, total_operators: { type: "integer" }, anomalies: objects, summary: text }),
  who_operates_like_me: result({ you: object, nearest_neighbors: objects, window: text, total_compared: { type: "integer" }, evaluation: object }),
  compare_to_field: result({ operator: nullableObject, window: text, total_operators: { type: "integer" }, comparison: objects, evaluation: object }),
  operator_signature: result({ operator: nullableObject, signature: text, signature_label: text, archetype: text, dominant_trait: text, metrics: object, closest_comparables: objects, window: text, share: object, evaluation: object }),
} as const;
