import "server-only";

/**
 * lib/exchange/starter-label.ts — who may label a Signal "starter".
 *
 * A "starter" label tells a first-time contributor that a Signal is a good
 * place to begin. A publisher cannot award it to itself: it is accepted only
 * when the Steward confirms it on the same publish or revision request, by
 * authenticating as the Steward domain (either by publishing as that domain,
 * or by adding the Steward's key in `x-exchange-steward-key`).
 */

import type { NextRequest } from "next/server";
import { authenticateCompany, normalizeDomain, referenceDomain } from "./server";

export const STARTER_LABEL_ERROR =
  "Not authorized: the starter difficulty label is confirmed by the Steward. Publish with difficulty standard or advanced, or ask the Steward to confirm.";

export function declaresStarter(signal: { requirements?: { difficulty?: string } | undefined } | object): boolean {
  return (signal as { requirements?: { difficulty?: string } }).requirements?.difficulty === "starter";
}

/** True when this request carries the Steward's authority: it is made as the Steward domain, or co-signed with the Steward key. */
export async function stewardConfirmsRequest(req: NextRequest, authenticatedDomain: string): Promise<boolean> {
  if (normalizeDomain(authenticatedDomain) === referenceDomain()) return true;
  const stewardKey = req.headers.get("x-exchange-steward-key");
  if (!stewardKey) return false;
  try {
    return await authenticateCompany(referenceDomain(), stewardKey);
  } catch {
    return false;
  }
}

/** Throws unless the document is free of a starter label or the Steward has confirmed it. */
export function assertStarterAuthority(signal: object, stewardConfirmed: boolean | undefined): void {
  if (declaresStarter(signal) && stewardConfirmed !== true) throw new Error(STARTER_LABEL_ERROR);
}
