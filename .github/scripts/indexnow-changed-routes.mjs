#!/usr/bin/env node
/**
 * .github/scripts/indexnow-changed-routes.mjs
 *
 * Maps the files changed in a production deploy to the public page routes an
 * IndexNow submission should name. Used by .github/workflows/indexnow-on-deploy.yml.
 *
 * Owner rule: one IndexNow submission per material change. This only emits
 * routes whose page source or content file changed; it never emits the whole
 * site. /api/indexnow still filters to the intended (indexable) set.
 *
 * Lives under .github/ (not scripts/) on purpose: scripts/ is in the Vercel
 * ignored-build-step file list, so editing this would trigger a prod build.
 *
 * CLI:
 *   node .github/scripts/indexnow-changed-routes.mjs --base <sha> --head <sha>
 *   node .github/scripts/indexnow-changed-routes.mjs --paths "/a,/b"
 * Prints a JSON array of absolute URLs on stdout (empty array = nothing to send).
 */

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const SITE_ORIGIN = "https://signalaf.com";
// Above this many routes the change looks like a sweep, not a material edit.
export const MAX_ROUTES = 25;

// First path segments that are never search surfaces.
const SKIP_FIRST_SEGMENTS = new Set([
  "api", "internal", "auth", "login", "me", "editor", "user", "s",
]);
const PAGE_FILE = /^app\/(?:(.+)\/)?page\.(?:tsx|jsx|ts|js|mdx)$/;
const CONTENT_FILE = /^content\/blog\/([A-Za-z0-9][A-Za-z0-9_-]*)\.(?:md|mdx)$/;

/** Map one repo-relative file path to a route ("/x"), or null if not page-like. */
export function routeForFile(file) {
  const content = CONTENT_FILE.exec(file);
  if (content) return `/blog/${content[1]}`;

  const page = PAGE_FILE.exec(file);
  if (!page) return null;
  const raw = (page[1] ?? "").split("/");
  if (raw.some((s) => s.startsWith("(."))) return null; // intercepting routes: (.)x (..)x (...)x
  const segments = raw
    .filter((s) => s && !(s.startsWith("(") && s.endsWith(")"))); // route groups
  if (segments.some((s) => s.startsWith("[") || s.startsWith("@") || s.startsWith("_"))) {
    return null; // dynamic, parallel or private segments
  }
  if (segments.length && SKIP_FIRST_SEGMENTS.has(segments[0])) return null;
  return "/" + segments.join("/");
}

/**
 * Parse `git diff --name-status --no-renames` output. Deleted files are
 * dropped (a removed page is not something to announce).
 */
export function changedFilesFromNameStatus(text) {
  const files = [];
  for (const line of text.split("\n")) {
    const [status, ...rest] = line.split("\t");
    if (!status || !rest.length || status.startsWith("D")) continue;
    files.push(rest.join("\t"));
  }
  return files;
}

export function routesForFiles(files) {
  return [...new Set(files.map(routeForFile).filter(Boolean))].sort();
}

/** Validate operator-supplied explicit paths. Throws on anything odd. */
export function parseExplicitPaths(input) {
  const out = [];
  for (const raw of String(input ?? "").split(/[,\s]+/).filter(Boolean)) {
    if (!/^\/[A-Za-z0-9/_.-]*$/.test(raw) || raw.includes("..") || raw.includes("//")) {
      throw new Error(`invalid path: ${raw.slice(0, 80)}`);
    }
    out.push(raw.length > 1 ? raw.replace(/\/+$/, "") : raw);
  }
  return [...new Set(out)];
}

export function toUrls(routes, origin = SITE_ORIGIN) {
  return routes.map((r) => (r === "/" ? `${origin}/` : `${origin}${r}`));
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

function main() {
  const explicit = arg("paths");
  let routes;
  if (explicit !== undefined && explicit.trim() !== "") {
    routes = parseExplicitPaths(explicit);
  } else {
    const base = arg("base");
    const head = arg("head");
    if (!base || !head) throw new Error("need --base and --head, or --paths");
    if (!/^[0-9a-f]{7,40}$/.test(base) || !/^[0-9a-f]{7,40}$/.test(head)) {
      throw new Error("base/head must be commit SHAs");
    }
    const diff = execFileSync(
      "git",
      ["diff", "--name-status", "--no-renames", `${base}..${head}`],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    routes = routesForFiles(changedFilesFromNameStatus(diff));
    if (routes.length > MAX_ROUTES) {
      console.error(
        `::warning::IndexNow: ${routes.length} page routes changed (> ${MAX_ROUTES}); not submitting automatically. ` +
          `Re-run the workflow manually with explicit paths for the pages that materially changed.`,
      );
      process.stdout.write("[]\n");
      return;
    }
  }
  process.stdout.write(JSON.stringify(toUrls(routes)) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(`indexnow-changed-routes: ${e.message}`);
    process.exit(1);
  }
}
