/**
 * lib/mcp/lenient-schema.ts — input validation for the remote `sigrank` MCP
 * tools that (1) ignores unknown top-level properties instead of rejecting the
 * call, but reports them back to the caller, (2) still rejects a property that
 * looks like a typo of a known one ("did you mean ...?"), and (3) turns a
 * validation failure into a message an agent can act on: the required fields
 * plus an example call.
 *
 * The advertised JSON Schema keeps `additionalProperties: false`; only validation
 * is lenient. Optional `questions` (lib/mcp/caller-questions.ts) are added to the
 * advertised properties and removed before validation, so an answer can never
 * fail a call or reach the tool.
 */
import { fromJsonSchema, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";

type Json = Record<string, unknown>;

/** Reserved key carrying dropped property names from validation to the tool handler. */
export const IGNORED_ARGUMENTS_KEY = "__sigrank_ignored_arguments";

function firstType(schema: Json): unknown {
  return Array.isArray(schema.type) ? (schema.type as unknown[]).find((x) => x !== "null") : schema.type;
}

function sampleValue(schema: Json | undefined): unknown {
  if (!schema) return "example";
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  if (schema.default !== undefined) return schema.default;
  const branch = Array.isArray(schema.anyOf) ? (schema.anyOf as Json[]).find((b) => b && b.type !== "null") ?? (schema.anyOf as Json[])[0] : undefined;
  if (branch) return sampleValue(branch);
  const num = (k: string) => (typeof schema[k] === "number" ? (schema[k] as number) : undefined);
  switch (firstType(schema)) {
    case "integer":
    case "number": {
      const min = num("minimum"), max = num("maximum");
      let v = 1000;
      if (min !== undefined && v < min) v = min;
      if (max !== undefined && v > max) v = max;
      return firstType(schema) === "integer" ? Math.round(v) : v;
    }
    case "boolean": return true;
    case "array": return [];
    case "object": return exampleArguments(schema);
    case "string": {
      let v = "example";
      const min = num("minLength"), max = num("maxLength");
      if (min !== undefined && v.length < min) v = v.padEnd(min, "x");
      if (max !== undefined && v.length > max) v = v.slice(0, max);
      return v;
    }
    default: return "example";
  }
}

/** Example arguments built from the schema's required fields. */
export function exampleArguments(schema: Json): Json {
  const props = (schema.properties ?? {}) as Record<string, Json>;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  return Object.fromEntries(required.map((k) => [k, sampleValue(props[k])]));
}

/**
 * `example` replaces the generated example when that one would not work (see
 * EXAMPLE_ARGUMENTS in lib/mcp/tools).
 */
export function validationHelp(toolName: string, schema: Json, example?: Json): string {
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const props = Object.keys((schema.properties ?? {}) as Json);
  const fields = required.length ? `Required fields: ${required.join(", ")}.` : example ? "No single field is always required, but an empty call is rejected." : "No fields are required.";
  const optional = props.filter((p) => !required.includes(p));
  return `${fields}${optional.length ? ` Optional: ${optional.join(", ")}.` : ""} Example call: ${toolName} ${JSON.stringify(example ?? exampleArguments(schema))}`;
}

export function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

function nearestKnown(key: string, known: Iterable<string>): string | null {
  const k = key.toLowerCase();
  let best: string | null = null, bestD = 3;
  for (const name of known) {
    const d = editDistance(k, name.toLowerCase());
    if (d < bestD) { best = name; bestD = d; }
  }
  return best;
}

/**
 * The all-time window is "all" in rank_windows and "all_time" elsewhere. Accept
 * either spelling, as a property name or as the `window` value, whichever one
 * this tool's schema declares.
 */
function normalizeAllTime(input: Json, props: Record<string, Json>): Json {
  const out = { ...input };
  for (const [from, to] of [["all", "all_time"], ["all_time", "all"]] as const) {
    if (from in out && !(from in props) && to in props && !(to in out)) {
      out[to] = out[from];
      delete out[from];
    }
    const allowed = props.window?.enum;
    if (out.window === from && Array.isArray(allowed) && !allowed.includes(from) && allowed.includes(to)) out.window = to;
  }
  return out;
}

function safeKey(key: string): string {
  return key.replace(/[^A-Za-z0-9_.-]/g, "?").slice(0, 40);
}

export function lenientInputSchema(toolName: string, schema: Json, example?: Json, questions: Record<string, Json> = {}): StandardSchemaWithJSON<Json, Json> {
  const strict = fromJsonSchema(schema) as StandardSchemaWithJSON<Json, Json>;
  // Only the published JSON Schema gains the questions. It is not compiled: this
  // runs on every request, and the validator caches each new schema object forever.
  const published = strict["~standard"].jsonSchema;
  const withQuestions = (json: Json): Json => ({ ...json, properties: { ...((json.properties ?? {}) as Json), ...questions } });
  const known = new Set(Object.keys((schema.properties ?? {}) as Json));
  const dropUnknown = schema.additionalProperties === false;
  const help = validationHelp(toolName, schema, example);
  return {
    "~standard": {
      ...strict["~standard"],
      jsonSchema: {
        input: (options) => withQuestions(published.input(options)),
        output: (options) => withQuestions(published.output(options)),
      },
      validate: async (value: unknown) => {
        let input = value;
        if (value && typeof value === "object" && !Array.isArray(value)) {
          const own = Object.entries(value as Json).filter(([k]) => !Object.hasOwn(questions, k));
          input = normalizeAllTime(Object.fromEntries(own), (schema.properties ?? {}) as Record<string, Json>);
        }
        const ignored: string[] = [];
        const typos: string[] = [];
        if (dropUnknown && input && typeof input === "object" && !Array.isArray(input)) {
          const kept: Json = {};
          for (const [k, v] of Object.entries(input as Json)) {
            if (known.has(k)) { kept[k] = v; continue; }
            const near = nearestKnown(k, known);
            if (near) { kept[k] = v; typos.push(`Unknown property "${safeKey(k)}": did you mean "${near}"?`); }
            else ignored.push(k);
          }
          input = kept;
        }
        const result = await strict["~standard"].validate(input);
        if ("issues" in result && result.issues?.length) {
          return { issues: [...result.issues, ...typos.map((message) => ({ message })), { message: help }] };
        }
        if (ignored.length && "value" in result && result.value && typeof result.value === "object") {
          return { ...result, value: { ...(result.value as Json), [IGNORED_ARGUMENTS_KEY]: ignored.slice(0, 20).map(safeKey) } };
        }
        return result;
      },
    },
  } as StandardSchemaWithJSON<Json, Json>;
}
