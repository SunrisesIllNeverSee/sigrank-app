/**
 * Worked examples served under /schemas/exchange-signal/1.1/examples/.
 * Each document carries `"example": true` and validates against the live
 * schemas (checked by __tests__/mcp/exchange-examples.test.ts), so an example
 * cannot drift from what the Exchange accepts.
 */

import signal from "./exchange-signal-1.1.example.json";
import attempt from "./signal-attempt.example.json";
import submission from "./signal-submission.example.json";

export const EXCHANGE_EXAMPLES = {
  signal: { file: "signal.json", description: "A complete exchange-signal/1.1 document, including the optional requirements block. A publisher sends this shape to create a Signal.", document: signal },
  attempt: { file: "attempt.json", description: "The body of POST /api/exchange/signals/{signal_id}/attempts, or the arguments of exchange_create_attempt apart from signal_id.", document: attempt },
  submission: { file: "submission.json", description: "A submission for the example Signal: media_type and body as exchange_validate_submission and exchange_submit_attempt take them. Over HTTP, send the body string as the request body with media_type as Content-Type.", document: submission },
} as const;

export type ExchangeExampleName = keyof typeof EXCHANGE_EXAMPLES;

/** Accepts "signal" or "signal.json". */
export function resolveExampleName(name: string): ExchangeExampleName | null {
  const bare = name.endsWith(".json") ? name.slice(0, -5) : name;
  return Object.prototype.hasOwnProperty.call(EXCHANGE_EXAMPLES, bare) ? (bare as ExchangeExampleName) : null;
}
