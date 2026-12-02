#!/usr/bin/env node
/**
 * Steward-side check for an application program submission. Read-only.
 *
 *   node --experimental-strip-types scripts/check-program-submission.mjs <submission.json>
 *     [--siblings <file-or-dir>]   other submissions to the same Signal (JSON body, an
 *                                  {id, body} record, or an array of either)
 *     [--self-id <id>]             this submission's id, excluded from the sibling comparison
 *     [--catalog-file <file>]      use a saved list of public programs instead of fetching
 *     [--no-catalog]               skip the AQUA catalog comparison
 *
 * The input is the submission body, or a record with a `body` field. Prints a
 * JSON report with a suggested verdict (accept / needs_revision / duplicate /
 * reject) and the reasons. The steward decides. Nothing is written anywhere.
 */
import { readFileSync } from "node:fs";
import { checkSubmission, loadPublicCatalog } from "./program-intake/check.ts";
import { loadSiblings } from "./program-intake/siblings.ts";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--siblings", "--self-id", "--catalog-file"];
// A flag's value must not be another flag: `--siblings --no-catalog` is an error, not a path.
const flag = (name) => {
  const i = args.indexOf(name);
  if (i === -1) return null;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) { console.error(`${name} needs a value`); process.exit(2); }
  return v;
};
const has = (name) => args.includes(name);
const file = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1] ?? ""));
if (!file) { console.error("usage: check-program-submission.mjs <submission.json> [--siblings <file-or-dir>] [--self-id <id>] [--catalog-file <file>] [--no-catalog]"); process.exit(2); }

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

const raw = readJson(file);
const body = raw && typeof raw === "object" && raw.body && typeof raw.body === "object" ? raw.body : raw;
const selfId = flag("--self-id") ?? (raw && raw.id ? String(raw.id) : undefined);

let catalog = [];
let catalogNote = null;
let catalogTruncated = false;
if (flag("--catalog-file")) {
  catalog = readJson(flag("--catalog-file"));
  if (!Array.isArray(catalog)) { console.error("--catalog-file must contain a JSON array of programs"); process.exit(2); }
} else if (!has("--no-catalog")) {
  try { ({ programs: catalog, truncated: catalogTruncated } = await loadPublicCatalog()); }
  catch (e) { catalogNote = `AQUA catalog comparison skipped: ${e instanceof Error ? e.message : "unavailable"}`; }
}

const report = await checkSubmission(body, { catalog, siblings: loadSiblings(flag("--siblings"), file), selfId, catalogTruncated });
if (catalogNote) report.reasons.push({ code: "catalog_unavailable", severity: "info", detail: `${catalogNote}. Duplicate check against the catalog did not run.` });
console.log(JSON.stringify(report, null, 2));
