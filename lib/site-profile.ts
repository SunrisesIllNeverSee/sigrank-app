/**
 * lib/site-profile.ts — Domain-based profile selection for multi-domain
 * deployments from the same sigrank-app codebase.
 *
 * signalaf.com is the only site deployed from this repo. The sigeconomy
 * profile was removed when sigeconomy.com was retired (owner, 2026-11-11).
 * The profile table is kept so a future second domain can be added without
 * changing callers.
 *
 * Canon-backed values come from lib/canon-entities.ts.
 */

export type SiteProfileId = "signalaf";

export interface SiteProfile {
  profileId: SiteProfileId;
  domain: string;
  /** Site-specific name for WebSite schema and OG metadata. NOT canon-backed. */
  siteName: string;
  /** Site-specific alternate names for SEO. NOT canon-backed. */
  alternateNames: string[];
  /** Site-specific tagline for WebSite.description. NOT canon-backed. */
  siteTagline: string;
  /** Site-specific description for the SoftwareApplication product block.
   *  When null, the canon description from canon-entities.ts is used. */
  productSeoDescription: string | null;
}

const PROFILES: Record<SiteProfileId, SiteProfile> = {
  signalaf: {
    profileId: "signalaf",
    domain: "https://signalaf.com",
    siteName: "SigRank SignalAF",
    alternateNames: ["SigRank", "SignalAF", "signalaf", "SigRank SignalAF"],
    siteTagline:
      "SigRank SignalAF ranks AI operators by Yield (\u03A5 = cache_read \u00D7 output / input\u00B2) \u2014 " +
      "token-cascade efficiency, not raw spend. Privacy-preserving: token counts only, never prompts.",
    productSeoDescription:
      "Leaderboard measuring AI users (operators) by token cascade efficiency " +
      "(\u03A5 Yield, C:I:O) and operator classes. Privacy-preserving, on-device telemetry " +
      "with ed25519-signed submissions.",
  },
};

function detectProfile(): SiteProfileId {
  return "signalaf";
}

/** Active site profile, selected by domain. */
export const activeProfile: SiteProfile = PROFILES[detectProfile()];
