import "server-only";

/**
 * lib/exchange/starter-label.ts — who may label a Signal "starter".
 *
 * A "starter" label tells a first-time contributor that a Signal is a good
 * place to begin. A publisher cannot award it to itself: it is accepted only
 * when the Steward confirms it on the same publish or revision request, by
 * publishing as the Steward domain itself.
 */

import { normalizeDomain, referenceDomain } from "./server";

export const STARTER_LABEL_ERROR =
  "Not authorized: the starter difficulty label is confirmed by the Steward. Publish with difficulty standard or advanced, or ask the Steward to confirm.";

export function declaresStarter(signal: { requirements?: { difficulty?: string } | undefined } | object): boolean {
  return (signal as { requirements?: { difficulty?: string } }).requirements?.difficulty === "starter";
}

/** True when the request is made as the Steward domain. A publisher cannot confirm its own starter label. */
export function stewardConfirmsRequest(authenticatedDomain: string): boolean {
  return normalizeDomain(authenticatedDomain) === referenceDomain();
}

/** Throws unless the document is free of a starter label or the Steward has confirmed it. */
export function assertStarterAuthority(signal: object, stewardConfirmed: boolean | undefined): void {
  if (declaresStarter(signal) && stewardConfirmed !== true) throw new Error(STARTER_LABEL_ERROR);
}
