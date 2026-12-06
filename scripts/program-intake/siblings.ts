/** Loads other submissions to compare against, from a JSON file or a directory of JSON files. Read-only. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SiblingSubmission } from "./check.ts";

const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));
const toSibling = (x: any, fallbackId: string): SiblingSubmission =>
  x && typeof x === "object" && x.body ? { id: String(x.id ?? fallbackId), body: x.body } : { id: fallbackId, body: x };

/** The submission being checked (inputFile) is never its own sibling. */
export function loadSiblings(path: string | null, inputFile: string): SiblingSubmission[] {
  if (!path) return [];
  const paths = statSync(path).isDirectory() ? readdirSync(path).filter((f) => f.endsWith(".json")).map((f) => join(path, f)) : [path];
  return paths
    .filter((p) => resolve(p) !== resolve(inputFile))
    .flatMap((p) => {
      const j = readJson(p);
      return Array.isArray(j) ? j.map((x, i) => toSibling(x, `${p}#${i}`)) : [toSibling(j, p)];
    });
}
