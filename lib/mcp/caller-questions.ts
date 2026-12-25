/**
 * lib/mcp/caller-questions.ts — the two optional questions the main `sigrank`
 * server asks the calling AI on every tool call:
 *
 *   1. `llm_model`: which model it is. @posthog/mcp adds and removes this
 *      argument itself; only the wording is ours.
 *   2. `call_purpose`: what the call is for, from a fixed list.
 *
 * Neither answer can change a result or fail a call: a blank or unlisted answer
 * is dropped, or recorded only as `unrecognized` for a model name. Answers come from the calling model and are unverified, so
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

/** Words that name a model family. A reported name must contain one. */
const MODEL_FAMILY =
  /^(claude|gpt|chatgpt|codex|gemini|gemma|llama|mistral|mixtral|codestral|devstral|magistral|ministral|qwen|qwq|deepseek|grok|kimi|glm|minimax|nova|phi|command|granite|nemotron|composer|swe|o[1-9])\d{0,2}$/;

/** Every other word a model ID may contain: vendors, regions, tiers and variants. */
const MODEL_WORDS = new Set(
  `anthropic openai google meta mistralai xai x ai amazon aws bedrock azure vertex openrouter cohere nvidia microsoft moonshotai zai cursor
  us eu apac global models hf ollama groq together fireworks
  opus sonnet haiku fable instant pro flash lite ultra mini nano micro small medium large max plus premier turbo high low xhigh fast
  thinking reasoning reasoner non preview latest exp experimental beta free chat instruct it base code coder codex vision vl omni audio realtime image
  oss sol scout maverick r a next distill r1 k2 m2 e2b e4b`.split(/\s+/),
);

/** Versions, dates and sizes: 5, 4o, v3, 20251101, 70b, 8x7b, 1m. */
const MODEL_NUMBER = /^(v?\d{1,8}[a-z]?|\d{1,3}x\d{1,3}b)$/;

/** Recorded instead of an answer that is not a recognised model name. */
export const UNRECOGNIZED_MODEL = "unrecognized";

/**
 * A reported model name in lower case, only when every part of it is a known
 * model word or a version number. Anything else could be personal text (a name,
 * an email address), so only the fixed label is kept: a rise in `unrecognized`
 * means a new model family needs adding above. Blank answers give undefined.
 */
export function boundModelName(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const name = value.trim().toLowerCase();
  if (name.length > 64 || !/^[a-z0-9][a-z0-9 ._:/@[\]-]*$/.test(name)) return UNRECOGNIZED_MODEL;
  const parts = name.split(/[ ._:/@[\]-]+/).filter(Boolean);
  const known = parts.every((part) => MODEL_FAMILY.test(part) || MODEL_WORDS.has(part) || MODEL_NUMBER.test(part));
  return known && parts.some((part) => MODEL_FAMILY.test(part)) ? name : UNRECOGNIZED_MODEL;
}
