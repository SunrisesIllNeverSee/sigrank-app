/**
 * Recovery WS3 (R-14 / TECH-07): legacy redirect table, duplicate-URL folds and
 * dashboard meta. Run: node --experimental-strip-types --test __tests__/seo/legacy-redirects.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

function redirects() {
  const re = /source:\s*"([^"]+)",\s*destination:\s*"([^"]+)",\s*permanent:\s*(true|false)/g;
  const out = {};
  let m;
  const src = read("next.config.ts");
  while ((m = re.exec(src))) out[m[1]] = { destination: m[2], permanent: m[3] === "true" };
  return out;
}

const NEW = {
  "/ai-operator": "/ai-operator-scoring",
  "/ai-user-leaderboard": "/board/all",
  "/board": "/board/all",
  "/vercel/import": "/vercel",
};

// Duplicate-200 URLs folded by canonical only: a redirect here can loop with the static
// directory index (/dashboards) or Next's trailing-slash handling.
const CANONICAL_ONLY = ["/dashboards/index.html", "/dashboards/", "/tools/yield-calculator/"];

// Paths deliberately left 404 (no same-intent replacement, or owner removal).
const LEFT_404 = ["/operators", "/marketplace", "/sandbox", "/account/subscription",
  "/blog/google-doesnt-know-what-an-ai-user-leaderboard-is",
  "/wiki/ct", "/wiki/tests", "/wiki/measurement", "/wiki/validation", "/wiki/governance"];

function routeExists(path) {
  const p = path.split("#")[0].split("?")[0];
  if (p === "/") return existsSync(join(ROOT, "app/page.tsx"));
  if (existsSync(join(ROOT, "public", p)) && p.includes(".")) return true;
  const segs = p.split("/").filter(Boolean);
  const walk = (dir, i) => {
    if (i === segs.length) {
      return existsSync(join(dir, "page.tsx")) || existsSync(join(dir, "route.ts"));
    }
    if (!existsSync(dir)) return false;
    const names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    for (const n of names) {
      if (n === segs[i] || /^\[[^\]]+\]$/.test(n) || /^\(.+\)$/.test(n)) {
        if (walk(join(dir, n), i + 1)) return true;
      }
    }
    return false;
  };
  return walk(join(ROOT, "app"), 0);
}

test("new legacy redirects are permanent and exact", () => {
  const r = redirects();
  for (const [from, to] of Object.entries(NEW)) {
    assert.deepEqual(r[from], { destination: to, permanent: true }, from);
  }
});

test("paths without a clear replacement are not redirected", () => {
  const r = redirects();
  for (const p of LEFT_404) assert.equal(r[p], undefined, p);
});

test("duplicate-200 URLs are not redirected and no redirect source ends in a slash", () => {
  const r = redirects();
  for (const p of CANONICAL_ONLY) assert.equal(r[p], undefined, p);
  for (const from of Object.keys(r)) assert.ok(from === "/" || !from.endsWith("/"), `${from} ends in /`);
});

test("no redirect destination is itself a redirect or a missing route", () => {
  const r = redirects();
  for (const [from, { destination }] of Object.entries(r)) {
    const dest = destination.split("#")[0].split("?")[0];
    const norm = dest.replace(/\/+$/, "") || "/";
    assert.equal(r[dest] === undefined && r[norm] === undefined, true, `${from} -> ${destination} chains`);
    assert.equal(routeExists(dest), true, `${from} -> ${destination} has no route`);
  }
});

test("every public/dashboards/*.html has a description and a canonical", () => {
  const dir = join(ROOT, "public/dashboards");
  const files = readdirSync(dir).filter((f) => f.endsWith(".html"));
  assert.ok(files.length >= 7);
  for (const f of files) {
    const s = readFileSync(join(dir, f), "utf8");
    assert.match(s, /<meta name="description" content="[^"]{30,}"/, `${f} description`);
    const canon = f === "index.html" ? "https://signalaf.com/dashboards" : `https://signalaf.com/dashboards/${f}`;
    assert.ok(s.includes(`<link rel="canonical" href="${canon}">`), `${f} canonical`);
  }
});
