/**
 * lib/seo/indexing-policy.ts — the single search-index eligibility contract
 * for operator profile surfaces (SEARCH-RECOVERY Phase 1).
 *
 * One policy governs both consumers, so they can never disagree:
 *
 *   app/user/[codename]/page.tsx  — `robots` metadata (index,follow vs
 *                                   noindex,follow) via operatorProfileRobots.
 *   app/sitemap.ts                — sitemap inclusion via operatorSitemapEntry.
 *
 * A profile is search-indexable iff OPERATOR_PROFILES_SEARCH_INDEXABLE is on
 * (it is OFF since the owner decision of 2026-12-01) and the operator is
 * claimed, not retired, not private, and has at least one metric snapshot. `verification_status` is
 * deliberately NOT part of the contract — it currently flags too few
 * legitimate live users to be an index-eligibility signal.
 *
 * This module is import-free by design so `node --test` suites can import the
 * real predicate directly (see __tests__/seo/indexing-policy.test.mjs) — a
 * mirrored copy could drift from production behavior undetected.
 */

export interface SearchIndexableOperator {
  claimed: boolean;
  status?: string | null;
  profile_visibility?: string | null;
}

/**
 * Site-wide switch for operator profile indexing.
 *
 * Owner decision 2026-12-01 (signalaf.com recovery): reduce the profile
 * footprint in GOOGLE's index so core product, research, methodology, tools
 * and comparison pages come first. While this is `false`, EVERY /user/*
 * profile, the claimed ones included:
 *   - tells Google `noindex, follow` (googlebot meta; generic robots, which
 *     Bing reads, is unchanged: see operatorProfileRobots),
 *   - is left out of sitemap.xml,
 *   - is linked with rel="nofollow" (keeps Google's crawl off pages it may
 *     not index; rel has no per-engine form, so Bing sees it too).
 * Profiles stay live (200), keep their features and keep their links. Set it
 * back to `true` to restore the per-operator eligibility rule below; nothing
 * else needs to change.
 */
export const OPERATOR_PROFILES_SEARCH_INDEXABLE: boolean = false;

/**
 * Is this operator profile eligible for Google Search indexing? (Drives the
 * googlebot meta, sitemap membership and link rel.)
 * `hasMetricSnapshot` is supplied by the caller because the signal differs by
 * surface: the profile page knows it as `!row.pending`; the sitemap derives it
 * from a snapshot-existence query.
 */
export function isIndexableOperatorProfile(
  operator: SearchIndexableOperator,
  hasMetricSnapshot: boolean,
): boolean {
  return (
    OPERATOR_PROFILES_SEARCH_INDEXABLE &&
    meetsProfileEligibility(operator, hasMetricSnapshot)
  );
}

/**
 * The per-operator eligibility conditions (claimed, not retired, not private,
 * has a snapshot). On their own they no longer make a profile indexable: the
 * site-wide switch above must also be on. Kept separate so the conditions stay
 * tested and come back unchanged when the switch is flipped.
 */
export function meetsProfileEligibility(
  operator: SearchIndexableOperator,
  hasMetricSnapshot: boolean,
): boolean {
  return (
    operator.claimed === true &&
    operator.status !== "retired" &&
    operator.profile_visibility !== "private" &&
    hasMetricSnapshot
  );
}

export interface OperatorProfileRobots {
  index: boolean;
  follow: boolean;
  googleBot?: { index: boolean; follow: boolean };
}

/**
 * `robots` metadata for an operator profile page.
 *
 * Generic robots (Bing and every other engine) follows the per-operator rule
 * only, exactly as before 2026-12-01: an eligible profile is `index, follow`,
 * an ineligible one `noindex, follow`.
 *
 * Google follows the site-wide switch as well. While
 * OPERATOR_PROFILES_SEARCH_INDEXABLE is off, an eligible profile also emits
 * <meta name="googlebot" content="noindex, follow">: the same Google-only
 * mechanism the /vs, /alternatives and /guides pages use
 * (googleOnlyRobots in search-index-policy.ts). The owner asked to reduce
 * GOOGLE's profile footprint; Bing, where the site ranks, is left alone.
 *
 * The page stays a 200 for humans and links stay followable. Never 404 or
 * redirect a profile solely over indexing.
 */
export function operatorProfileRobots(
  operator: SearchIndexableOperator,
  hasMetricSnapshot: boolean,
): OperatorProfileRobots {
  if (!meetsProfileEligibility(operator, hasMetricSnapshot)) {
    return { index: false, follow: true };
  }
  return OPERATOR_PROFILES_SEARCH_INDEXABLE
    ? { index: true, follow: true }
    : { index: true, follow: true, googleBot: { index: false, follow: true } };
}

/** May Google index a page carrying this robots value? */
export function googleMayIndex(robots: OperatorProfileRobots): boolean {
  return robots.index && robots.googleBot?.index !== false;
}

/** Structural subset of a LeaderboardRow the link policy needs. */
export interface IndexableRowLike {
  operator: SearchIndexableOperator;
  pending?: boolean;
}

/**
 * Is the /user/<codename> page for this leaderboard row index-eligible? Same
 * predicate the profile page uses for its robots decision
 * (`!row.pending` == "has a snapshot").
 */
export function isIndexableLeaderboardRow(row: IndexableRowLike): boolean {
  return isIndexableOperatorProfile(row.operator, !row.pending);
}

/**
 * `rel` for a server-rendered link to a profile (/user/*) or share (/s/*)
 * page. Index-eligible profiles get a normal link; the rest get
 * `nofollow` so list pages stop spending crawl on noindex profiles. The link
 * stays clickable for users. Anything not known to be eligible is nofollow.
 */
export function profileLinkRel(indexable: boolean | undefined): "nofollow" | undefined {
  return indexable === true ? undefined : "nofollow";
}

/**
 * `rel` for the profile link of an unranked-registered (UR) member row. A UR
 * member is a registered, claimed account with no metric snapshot yet
 * (`metrics: null`), so the shared eligibility rule decides, not a hard-coded
 * value: it is nofollow today and follows the policy if a UR member ever
 * qualifies.
 */
export function urMemberProfileRel(member: {
  identity_status: "public_profile" | "not_publicly_listed";
  metrics: unknown;
}): "nofollow" | undefined {
  return profileLinkRel(
    isIndexableOperatorProfile(
      {
        claimed: true,
        profile_visibility: member.identity_status === "public_profile" ? "public" : "private",
      },
      member.metrics != null,
    ),
  );
}

export interface SitemapOperatorRecord extends SearchIndexableOperator {
  codename: string;
}

export interface OperatorSitemapEntry {
  url: string;
  changeFrequency: "daily";
  priority: number;
}

/**
 * A sitemap entry for an operator profile, or null when the profile is not
 * search-indexable. Invariant: a /user/<codename> URL appears in sitemap.xml
 * iff its page is eligible for `index,follow`. Entries carry no `lastModified`
 * — Phase 1 emits no synthesized freshness timestamps.
 */
export function operatorSitemapEntry(
  operator: SitemapOperatorRecord,
  hasMetricSnapshot: boolean,
  origin: string,
): OperatorSitemapEntry | null {
  if (!isIndexableOperatorProfile(operator, hasMetricSnapshot)) return null;
  return buildOperatorSitemapEntry(operator.codename, origin);
}

/** The entry shape for one profile URL. No policy here: callers go through
 *  operatorSitemapEntry, which applies the indexing policy first. */
export function buildOperatorSitemapEntry(
  codename: string,
  origin: string,
): OperatorSitemapEntry {
  return {
    // encodeURIComponent keeps <loc> byte-identical to the page's
    // self-canonical (generated from the already-encoded raw codename).
    url: `${origin}/user/${encodeURIComponent(codename)}`,
    changeFrequency: "daily",
    priority: 0.8,
  };
}
