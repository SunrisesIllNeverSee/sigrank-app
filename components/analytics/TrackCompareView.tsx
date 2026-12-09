"use client";

import { useEffect, useRef } from "react";
import { track } from "@/lib/infra/posthog/events";

/**
 * Fires compare_viewed when a user lands on /compare with both operators
 * selected. isDefault distinguishes the default "you vs field" landing from
 * a user-chosen pair (both ?a= and ?b= present in the URL).
 *
 * Also bumps the "comparisons_ran" site counter when both operands are chosen.
 * This was previously done server-side (with headers() prefetch detection),
 * but moved client-side so the /compare page can be ISR (no headers() = no
 * dynamic rendering). The fire-and-forget fetch is fully defensive.
 */
export function TrackCompareView({ isDefault }: { isDefault: boolean }) {
  // One random key per view, stable across strict-mode double effects and
  // retries, so the server counts this view at most once.
  const keyRef = useRef<string | null>(null);
  useEffect(() => {
    track.compareViewed({ isDefault });
    if (!isDefault) {
      // Bump the site counter (fire-and-forget, errors swallowed server-side).
      // A 503 (idempotency storage not available yet) is skipped on purpose: the
      // counter is cosmetic and an unkeyed retry would double count.
      keyRef.current ??= crypto.randomUUID();
      fetch("/api/v1/stats/compare-bump", {
        method: "POST",
        headers: { "Idempotency-Key": keyRef.current },
      }).catch(() => {});
    }
  }, [isDefault]);
  return null;
}
