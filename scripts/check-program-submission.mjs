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
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkSubmission, loadPublicCatalog } from "./program-intake/check.ts";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1] ?? null; };
const has = (name) => args.includes(name);
const file = args.find((a, i) => !a.startsWith("--") && !["--siblings", "--self-id", "--catalog-file"].includes(args[i - 1] ?? ""));
if (!file) { console.error("usage: check-program-submission.mjs <submission.json> [--siblings <file-or-dir>] [--self-id <id>] [--catalog-file <file>] [--no-catalog]"); process.exit(2); }

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const toSibling = (x, fallbackId) => (x && typeof x === "object" && x.body ? { id: String(x.id ?? fallbackId), body: x.body } : { id: fallbackId, body: x });

function loadSiblings(path) {
  if (!path) return [];
  const paths = statSync(path).isDirectory() ? readdirSync(path).filter((f) => f.endsWith(".json")).map((f) => join(path, f)) : [path];
  return paths.flatMap((p) => { const j = readJson(p); return Array.isArray(j) ? j.map((x, i) => toSibling(x, `${p}#${i}`)) : [toSibling(j, p)]; });
}

const raw = readJson(file);
const body = raw && typeof raw === "object" && raw.body && typeof raw.body === "object" ? raw.body : raw;
const selfId = flag("--self-id") ?? (raw && raw.id ? String(raw.id) : undefined);

let catalog = [];
let catalogNote = null;
if (flag("--catalog-file")) catalog = readJson(flag("--catalog-file"));
else if (!has("--no-catalog")) {
  try { catalog = await loadPublicCatalog(); }
  catch (e) { catalogNote = `AQUA catalog comparison skipped: ${e instanceof Error ? e.message : "unavailable"}`; }
}

const report = await checkSubmission(body, { catalog, siblings: loadSiblings(flag("--siblings")), selfId });
if (catalogNote) report.reasons.push({ code: "catalog_unavailable", severity: "info", detail: `${catalogNote}. Duplicate check against the catalog did not run.` });
console.log(JSON.stringify(report, null, 2));
