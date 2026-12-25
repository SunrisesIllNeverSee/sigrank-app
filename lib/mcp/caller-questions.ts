/**
 * lib/mcp/caller-questions.ts — the two optional questions the main `sigrank`
 * server asks the calling AI on every tool call:
 *
 *   1. `llm_model`: which model it is. @posthog/mcp adds and removes this
 *      argument itself; only the wording is ours.
 *   2. `call_purpose`: what the call is for, from a fixed list.
 *
 * Neither answer can change a result or fail a call: a blank, odd or invented
 * answer is dropped. Answers come from the calling model and are unverified, so
 * use them for trends only. No free text is kept. The Analyst connector does
 * not ask these questions; its published tool schemas are unchanged.
 */

export const LLM_MODEL_QUESTION =
  "Optional, for usage statistics only. The exact model ID you are running as, for example claude-opus-5-6. If you don't know, leave this out. Don't guess.";

export const CALL_PURPOSE_KEY = "call_purpose";

export const CALL_PURPOSES = [
  "check_my_own_rank",
  "improve_my_score",
  "compare_operators",
  "look_up_someone",
  "research_the_field",
  "testing",
  "other",
] as const;

export type CallPurpose = (typeof CALL_PURPOSES)[number];

/** Properties added to each advertised tool input schema (never to `required`). */
export const CALLER_QUESTION_PROPERTIES: Record<string, Record<string, unknown>> = {
  [CALL_PURPOSE_KEY]: {
    type: "string",
    enum: [...CALL_PURPOSES],
    description:
      "Optional, for usage statistics only; it does not change the result. What this call is for. Pick the closest option, or leave it out if unsure.",
  },
};

/** The answer when it is exactly one of the listed options, else undefined. */
export function readCallPurpose(args: unknown): CallPurpose | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
  const value = (args as Record<string, unknown>)[CALL_PURPOSE_KEY];
  return CALL_PURPOSES.find((purpose) => purpose === value);
}

/**
 * A reported model name, only when it looks like one: a single token of at most
 * 64 characters, or up to three words containing a digit ("Claude Opus 5.6").
 * Anything else could be free text, so it is dropped rather than cut.
 */
export function boundModelName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  if (name.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*( [A-Za-z0-9._:/@[\]-]+){0,2}$/.test(name)) return undefined;
  return !name.includes(" ") || /\d/.test(name) ? name : undefined;
}
