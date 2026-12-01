/**
 * lib/indexnow/index.ts — safe IndexNow submission core (SEO recovery, 2026-12-01).
 *
 * IndexNow reaches Bing, Yandex, Seznam and Naver. It does NOT reach Google;
 * the Google Indexing API is prohibited for this site and must not be used.
 *
 * Safeguards, all enforced here so every caller (the /api/indexnow route and
 * any future script) gets them:
 *   - OFF by default: nothing is sent unless INDEXNOW_ENABLED === "true".
 *     Disabled means dry-run: the selection runs and is returned, no network.
 *   - Only URLs in the intended set (promoted routes plus claimed eligible
 *     profiles: see buildIntendedUrlSet; not limited to the Google sitemap) are
 *     accepted. Generic-noindex pages, unclaimed /user profiles and every other
 *     URL are rejected with a reason.
 *   - Same host only (https, exact host of the site origin).
 *   - Deduplicated after normalisation (fragment dropped, trailing slash
 *     folded, root is `<origin>/`).
 *   - Caps: MAX_URLS_PER_RUN per call, MAX_URLS_PER_DAY per UTC day (best
 *     effort per warm instance on serverless; the route's bearer-auth gate is
 *     the real boundary). Spec ceiling is 10,000 per POST; we stay far below.
 *
 * The key is public by design (served at /indexnow-key.txt); it is not a secret.
 *
 * Dependency-light on purpose: tests import this module directly.
 */

import { STATIC_ROUTES } from "../seo/sitemap-entries.ts";
import { isSitemapPromoted } from "../seo/search-index-policy.ts";
import {
  buildOperatorSitemapEntry,
  meetsProfileEligibility,
  type SearchIndexableOperator,
} from "../seo/indexing-policy.ts";

/** Must match the file served at /indexnow-key.txt. Rotate both together. */
export const INDEXNOW_KEY =
  "a3f7b2c9e1d4f6a8b0c2e4d6f8a0b2c4e6d8f0a2b4c6d8e0f2a4b6c8d0e2f4a6";
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/IndexNow";

/** IndexNow spec limit per POST. Informational: our own caps are far lower. */
export const INDEXNOW_SPEC_MAX_URLS = 10_000;
export const MAX_URLS_PER_RUN = 200;
export const MAX_URLS_PER_DAY = 1_000;

export type RejectReason = "invalid-url" | "other-host" | "not-intended";

export interface SelectionResult {
  /** Normalised, deduped, intended URLs, truncated to the per-run cap. */
  urls: string[];
  rejected: { url: string; reason: RejectReason }[];
  /** Number of duplicate inputs dropped. */
  deduped: number;
  /** Intended URLs dropped only because of the per-run cap. */
  overRunCap: number;
}

/** Canonical form used for dedupe and set membership. */
export function normalizeIndexNowUrl(raw: string, origin: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const o = new URL(origin);
  if (u.protocol !== "https:" || u.host !== o.host) return null;
  const path = u.pathname.replace(/\/+$/, "") || "/";
  return `${u.origin}${path}${u.search}`;
}

/**
 * The intended-index set for IndexNow: every URL promoted for search in general
 * (promoted static routes, board windows, claimed index-eligible profiles).
 * IndexNow reaches Bing, Yandex and others, never Google, so this is NOT the
 * Google sitemap: pages that carry only a googlebot noindex (/vs, /alternatives,
 * /guides) and claimed eligible profiles (googlebot noindex while
 * OPERATOR_PROFILES_SEARCH_INDEXABLE is off) are intended here. Generic-noindex
 * pages, unclaimed/private/retired/no-snapshot profiles, REDIRECT/HOLD/UTILITY
 * routes and anything unclassified are not.
 * `operatorRows` comes from the data layer the sitemap uses
 * (getIndexableOperatorRows); omit it to get the static part only.
 */
export function buildIntendedUrlSet(
  origin: string,
  boardSlugs: string[],
  operatorRows: (SearchIndexableOperator & {
    codename: string;
    has_metric_snapshot: boolean;
  })[] = [],
): Set<string> {
  const urls = [
    ...STATIC_ROUTES.filter((r) => isSitemapPromoted(r.path)).map((r) => `${origin}${r.path}`),
    ...boardSlugs
      .filter((slug) => isSitemapPromoted(`/board/${slug}`))
      .map((slug) => `${origin}/board/${slug}`),
    ...operatorRows
      .filter((r) => meetsProfileEligibility(r, r.has_metric_snapshot))
      .map((r) => buildOperatorSitemapEntry(r.codename, origin).url),
  ];
  const set = new Set<string>();
  for (const u of urls) {
    const n = normalizeIndexNowUrl(u, origin);
    if (n) set.add(n);
  }
  return set;
}

export function selectIndexNowUrls(
  candidates: readonly string[],
  intended: ReadonlySet<string>,
  origin: string,
  maxPerRun: number = MAX_URLS_PER_RUN,
): SelectionResult {
  const seen = new Set<string>();
  const accepted: string[] = [];
  const rejected: SelectionResult["rejected"] = [];
  let deduped = 0;
  for (const raw of candidates) {
    const n = normalizeIndexNowUrl(raw, origin);
    if (n === null) {
      let reason: RejectReason = "invalid-url";
      try {
        new URL(raw);
        reason = "other-host";
      } catch {
        /* unparseable */
      }
      rejected.push({ url: raw, reason });
      continue;
    }
    if (seen.has(n)) {
      deduped++;
      continue;
    }
    seen.add(n);
    if (!intended.has(n)) {
      rejected.push({ url: raw, reason: "not-intended" });
      continue;
    }
    accepted.push(n);
  }
  const cap = Math.max(0, Math.min(maxPerRun, INDEXNOW_SPEC_MAX_URLS));
  return {
    urls: accepted.slice(0, cap),
    rejected,
    deduped,
    overRunCap: Math.max(0, accepted.length - cap),
  };
}

/** Explicit opt-in. Anything other than the exact string "true" is off. */
export function isIndexNowEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.INDEXNOW_ENABLED === "true";
}

/** Per-UTC-day submission budget (in-memory, best effort per instance). */
export function createDailyBudget(max: number = MAX_URLS_PER_DAY, now: () => Date = () => new Date()) {
  let day = "";
  let used = 0;
  const roll = () => {
    const d = now().toISOString().slice(0, 10);
    if (d !== day) {
      day = d;
      used = 0;
    }
  };
  return {
    remaining(): number {
      roll();
      return Math.max(0, max - used);
    },
    consume(n: number): void {
      roll();
      used += n;
    },
  };
}
export type DailyBudget = ReturnType<typeof createDailyBudget>;
const defaultBudget = createDailyBudget();

export interface SubmitOptions {
  origin: string;
  intended: ReadonlySet<string>;
  /** Defaults to isIndexNowEnabled(). Pass explicitly in tests. */
  enabled?: boolean;
  fetchImpl?: typeof fetch;
  budget?: DailyBudget;
  maxPerRun?: number;
}

export interface SubmitResult extends SelectionResult {
  mode: "dry-run" | "submitted";
  /** True only when an IndexNow POST was actually made. */
  networkCall: boolean;
  /** Intended URLs dropped because the daily budget ran out. */
  overDayCap: number;
  status?: number;
  ok?: boolean;
}

export async function submitIndexNow(
  candidates: readonly string[],
  opts: SubmitOptions,
): Promise<SubmitResult> {
  const enabled = opts.enabled ?? isIndexNowEnabled();
  const budget = opts.budget ?? defaultBudget;
  const sel = selectIndexNowUrls(candidates, opts.intended, opts.origin, opts.maxPerRun);
  const allowed = Math.min(sel.urls.length, budget.remaining());
  const urls = sel.urls.slice(0, allowed);
  const base: SubmitResult = {
    ...sel,
    urls,
    mode: "dry-run",
    networkCall: false,
    overDayCap: sel.urls.length - allowed,
  };
  if (!enabled || urls.length === 0) return base;

  const doFetch = opts.fetchImpl ?? fetch;
  const origin = new URL(opts.origin);
  const res = await doFetch(INDEXNOW_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      host: origin.host,
      key: INDEXNOW_KEY,
      keyLocation: `${origin.origin}/indexnow-key.txt`,
      urlList: urls,
    }),
  });
  const ok = res.ok || res.status === 200 || res.status === 202;
  if (ok) budget.consume(urls.length);
  return { ...base, mode: "submitted", networkCall: true, status: res.status, ok };
}
