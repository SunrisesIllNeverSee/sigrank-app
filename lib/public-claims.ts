/**
 * lib/public-claims.ts — one source for facts that many pages repeat:
 * the TTEOP identifiers, where the numbers come from, which patent
 * applications were filed, and how Yield relates to Commitment Theory.
 *
 * Pages, llms files and JSON-LD import the wording from here so they cannot
 * drift apart. Each sentence names its own subject, because answer engines
 * quote single sentences without the page around them.
 *
 * Text only: nothing here selects, scores or ranks. Safe for server and client.
 */

import { STUDY_FIELD } from "@/lib/stats/operator-counts";

const n = (v: number) => v.toLocaleString("en-US");

// ─── TTEOP: three identifiers that are easy to mix up ───────────────────────

export const TTEOP = {
  name: "TTEOP (Token Telemetry Evaluation Operator Protocol)",
  /** Protocol identifier: names the rules a record follows. */
  protocol: "tteop/0.1-draft",
  /** Specification release SignalAF pins (package.json) and tests against. */
  release: "0.1.5-draft",
  package: "tteop-spec@0.1.5-draft",
  /** Legacy compatibility identifier; SignalAF's portable records carry it. */
  legacyAlias: "sigrank/0.1-draft",
} as const;

/** The "spec version" line on metric and wiki pages. */
export const TTEOP_SPEC_LABEL = `${TTEOP.name}, protocol ${TTEOP.protocol}, tested against spec release ${TTEOP.release}`;

/** How the three identifiers relate, in full. */
export const TTEOP_VERSION_NOTE =
  `TTEOP uses three identifiers. ${TTEOP.protocol} is the protocol identifier: it names the rules a record follows. ` +
  `${TTEOP.release} is the specification release: the published tteop-spec package that SignalAF tests against. ` +
  `${TTEOP.legacyAlias} is the legacy compatibility identifier: an older name for the same rules, which SignalAF's portable records still carry.`;

// ─── Provenance: four kinds of record that must not be read as one ──────────

/** Historical research records. Row and operator counts are both from the original scrape. */
export const STUDY_PROVENANCE =
  `The July 2026 study dataset holds ${n(STUDY_FIELD.operators)} records scraped from the public tokscale.ai leaderboard on ${STUDY_FIELD.collectedOn}. ` +
  "Those records were not submitted to SigRank and carry no signature.";

/** Why both 1,628 and 1,627 are published. */
export const STUDY_COUNT_NOTE =
  `The scrape returned ${n(STUDY_FIELD.operators)} leaderboard rows for ${n(STUDY_FIELD.uniqueOperators)} distinct operators, ` +
  "because one operator was listed twice with identical token counts.";

export const LIVE_BOARD_PROVENANCE =
  "The live SigRank board ranks claimed operators. New snapshots reach it through signed submissions that the server checks; " +
  "a claimed profile is not by itself proof of verified telemetry.";

/** The four record types, each with what it does and does not show. */
export const RECORD_TYPES = [
  {
    label: "Historical research records",
    text: `${STUDY_PROVENANCE} ${STUDY_COUNT_NOTE}`,
  },
  {
    label: "Unclaimed seeded profiles",
    text:
      "Operator records that nobody has claimed. Most were seeded from public leaderboard data. " +
      "They count toward tracked totals and are not ranked on the live board.",
  },
  {
    label: "Claimed live operators",
    text:
      "Operators who have shown control of their profile. Claiming proves who holds the profile; it does not verify the telemetry behind it.",
  },
  {
    label: "Cryptographically verified submissions",
    text:
      "Token-count snapshots signed with ed25519 by an enrolled device and checked by the server. " +
      "A valid signature shows which device key sent the counts and that they were not altered afterward; it does not prove the activity behind them.",
  },
] as const;

/** The same four record types as llms.txt lines. */
export const PROVENANCE_LINES = RECORD_TYPES.map((r) => `- **${r.label}:** ${r.text}`).join("\n");

// ─── Patents: filing facts only ─────────────────────────────────────────────
//
// Serial numbers, kinds and dates are as printed on the USPTO filing receipts.
// A receipt proves filing, not current status, so no status is stated here.
// Add one only after the application records themselves have been checked.

export const PATENT_FILINGS = [
  { serial: "63/877,177", kind: "provisional", filed: "2025-09-07" },
  { serial: "63/883,018", kind: "provisional", filed: "2025-09-17" },
  { serial: "19/426,028", kind: "nonprovisional", filed: "2025-12-18" },
  { serial: "63/991,282", kind: "provisional", filed: "2026-02-26" },
] as const;

/** Fits inside a parenthesis: "(MO§ES™, patent applications filed)". */
export const PATENT_SHORT = "patent applications filed";

export const PATENT_FILINGS_SENTENCE =
  "U.S. patent applications filed on the MO§ES™ work: " +
  PATENT_FILINGS.map((a) => `${a.serial} (${a.kind}, ${a.filed})`).join(", ") +
  ". An application is not a granted patent, and a filing date does not show an application's current status.";

// ─── SIGNA RATE: general on purpose ─────────────────────────────────────────
// Checked against computeSignaRate (Yield is not an input) and SORT_DEFAULT.
// Name no inputs or weights here.

export const SIGNA_SENTENCE =
  "SIGNA RATE is SignalAF's own composite score. It is separate from Yield, which is what the leaderboard ranks by.";

// ─── Yield and Commitment Theory ────────────────────────────────────────────
//
// Owner-approved wording of 2027-01-01, used verbatim. Shorter versions below
// are built from whole sentences of it. Do not paraphrase.

export const YIELD_INSTRUMENT =
  "Yield is an operational measurement instrument informed by Commitment Theory, not a formula uniquely dictated by the Conservation Law of Commitment.";

export const YIELD_RATIOS =
  "Leverage measures cached context reused per fresh input token. Velocity measures output generated per fresh input token. " +
  "Yield combines these two relationships multiplicatively:";

export const YIELD_FORMULA = "Υ = Leverage × Velocity = (R/I) × (O/I) = RO/I²";

/** R, I and O as defined by the TTEOP spec; needed wherever the formula stands alone. */
export const YIELD_SYMBOLS =
  "R is cache read tokens, I is fresh input tokens and O is output tokens.";

export const YIELD_SQUARE =
  "The squared denominator arises from the shared normalization of both relationships against fresh input.";

export const YIELD_THEORY =
  "Commitment Theory provides the theoretical motivation for investigating retention, reuse, transformation, and recursive application. " +
  "SigRank provides a computational observation layer through which related operational patterns can be measured.";

const YIELD_EMPIRICAL =
  "Yield describes token-flow composition. " +
  "Whether particular cascade compositions correspond to the preservation of semantic commitment remains an empirical question.";

export const YIELD_SCOPE =
  `${YIELD_EMPIRICAL} Cache creation is measured separately as construction; Yield captures realized reuse through cache reads.`;

/**
 * How the theory and SigRank relate. Owner wording of 2027-01-01, used
 * verbatim. Short labels say "foundation and motivation".
 */
export const THEORY_RELATION =
  "Commitment Theory and SigRank are foundation and motivation for each other: the theory grounds what SigRank measures, and SigRank gives the theory real operating patterns to study.";

/** The whole statement as text, for llms files and FAQ answers. */
export const YIELD_CANONICAL_TEXT = [
  YIELD_INSTRUMENT,
  `${YIELD_RATIOS} ${YIELD_FORMULA}. ${YIELD_SYMBOLS}`,
  YIELD_SQUARE,
  YIELD_THEORY,
  YIELD_SCOPE,
].join("\n\n");

/** Where the formula and its square come from. */
export const YIELD_DERIVATION = `${YIELD_RATIOS} ${YIELD_FORMULA}. ${YIELD_SYMBOLS} ${YIELD_SQUARE}`;

/** What the theory does and does not do for the metric. */
export const YIELD_THEORY_BOUNDARY = `${YIELD_INSTRUMENT} ${YIELD_EMPIRICAL}`;
