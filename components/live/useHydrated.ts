"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * false during server render and the first hydration pass, true afterwards.
 * Used so links to noindex share pages (/s/<codename>) reach users after
 * hydration but are not part of the server-rendered HTML that crawlers read
 * on list pages (SEO crawl-focus, 2026-11-30).
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
