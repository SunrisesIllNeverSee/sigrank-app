import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import fieldAnalysis from "@/public/data/field-analysis.json";
import pkg from "@/package.json";
import { mosesPatent, sigrankDataset } from "@/lib/jsonld";
import { SCIENCE_FAQS } from "@/lib/seo/page-faqs";
import { STUDY_FIELD } from "@/lib/stats/operator-counts";
import {
  PATENT_FILINGS,
  STUDY_PROVENANCE,
  TTEOP,
  YIELD_CANONICAL_TEXT,
  YIELD_DERIVATION,
  YIELD_THEORY_BOUNDARY,
} from "@/lib/public-claims";

/** Published source: pages, route handlers, and the modules that write their text. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}
// canon-entities mirrors an upstream canon file and is not rendered.
const PUBLIC_SOURCES = ["app", "components", "lib"]
  .flatMap(sources)
  .filter((p) => !p.endsWith("lib/canon-entities.ts") && !p.endsWith("lib/public-claims.ts"));
const offenders = (re: RegExp) => PUBLIC_SOURCES.filter((p) => re.test(readFileSync(p, "utf8")));

describe("public claims have one source", () => {
  it("pins the three TTEOP identifiers to the installed package", () => {
    expect(TTEOP.package).toBe(`tteop-spec@${pkg.devDependencies["tteop-spec"]}`);
    expect(TTEOP.release).toBe(pkg.devDependencies["tteop-spec"]);
    const validator = readFileSync("node_modules/tteop-spec/lib/envelope-validator.mjs", "utf8");
    expect(validator).toContain(TTEOP.protocol);
    expect(validator).toContain(TTEOP.legacyAlias);
  });

  it("explains both study counts, and the smaller one matches the study file", () => {
    expect(STUDY_FIELD.operators).toBe(fieldAnalysis.meta.total_classified);
    expect(STUDY_FIELD.uniqueOperators).toBe(fieldAnalysis.meta.total_scraped);
  });

  it("never describes the scraped study as built from signed snapshots", () => {
    const dataset = JSON.stringify(sigrankDataset());
    expect(dataset).toContain(STUDY_PROVENANCE);
    expect(dataset).not.toMatch(/Built from on-device|operators submit ed25519/i);
  });

  it("states patent filings in one place and claims no grant or current status", () => {
    const serials = PATENT_FILINGS.map((a) => a.serial.replace("/", "\\/")).join("|");
    expect(offenders(new RegExp(serials))).toEqual([]);
    expect(offenders(/patent[- ]pending|patented/i)).toEqual([]);
    expect(mosesPatent().identifier.map((i) => i.value)).toEqual(PATENT_FILINGS.map((a) => a.serial));
  });

  it("carries the approved Yield wording whole, and short forms only quote it", () => {
    expect(YIELD_CANONICAL_TEXT).toContain("Υ = Leverage × Velocity = (R/I) × (O/I) = RO/I²");
    const sentences = (t: string) => t.split(/(?<=[.:])\s+/);
    const canonical = new Set(sentences(YIELD_CANONICAL_TEXT));
    for (const s of [...sentences(YIELD_DERIVATION), ...sentences(YIELD_THEORY_BOUNDARY)]) {
      expect(canonical).toContain(s);
    }
    expect(SCIENCE_FAQS.map((f) => f.answer)).toContain(YIELD_CANONICAL_TEXT);
  });

  it("does not present token flow as proof of the Conservation Law", () => {
    expect(
      offenders(/mathematical basis for cascade|empirical signature of (the )?(conservation )?law|token commitment \(input/i),
    ).toEqual([]);
  });
});
