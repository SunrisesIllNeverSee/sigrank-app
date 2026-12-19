/**
 * __tests__/seo/indexnow-changed-routes.test.mjs
 *
 * Route mapping for the post-deploy IndexNow workflow
 * (.github/workflows/indexnow-on-deploy.yml). Real module, not a mirror.
 *
 *   node --experimental-strip-types --test __tests__/seo/indexnow-changed-routes.test.mjs
 */
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  routeForFile,
  changedFilesFromNameStatus,
  routesForFiles,
  parseExplicitPaths,
  toUrls,
} from "../../.github/scripts/indexnow-changed-routes.mjs";

test("static page files map to routes", () => {
  assert.equal(routeForFile("app/page.tsx"), "/");
  assert.equal(routeForFile("app/methodology/page.tsx"), "/methodology");
  assert.equal(routeForFile("app/docs/integrations/vercel/page.mdx"), "/docs/integrations/vercel");
  assert.equal(routeForFile("app/(marketing)/pricing/page.tsx"), "/pricing");
});

test("blog content files map to /blog/<slug>", () => {
  assert.equal(routeForFile("content/blog/volume-isnt-yield.md"), "/blog/volume-isnt-yield");
});

test("dynamic, api, internal, auth and non-page files are skipped", () => {
  for (const f of [
    "app/blog/[slug]/page.tsx",
    "app/user/[codename]/page.tsx",
    "app/api/indexnow/route.ts",
    "app/internal/foo/page.tsx",
    "app/auth/page.tsx",
    "app/login/page.tsx",
    "app/methodology/layout.tsx",
    "app/methodology/opengraph-image.tsx",
    "components/Foo.tsx",
    "lib/seo/sitemap-entries.ts",
    "content/blog/image.png",
    "app/about.md",
    "app/feed/(.)photo/page.tsx",
    "app/feed/(..)photo/page.tsx",
    "app/(...)photo/page.tsx",
  ]) {
    assert.equal(routeForFile(f), null, f);
  }
});

test("name-status parsing drops deletions and dedupes routes", () => {
  const diff = [
    "M\tapp/methodology/page.tsx",
    "D\tapp/old/page.tsx",
    "A\tcontent/blog/new-post.md",
    "M\tcontent/blog/new-post.md",
    "M\tlib/x.ts",
  ].join("\n");
  assert.deepEqual(routesForFiles(changedFilesFromNameStatus(diff)), [
    "/blog/new-post",
    "/methodology",
  ]);
});

test("nothing page-like -> empty", () => {
  assert.deepEqual(routesForFiles(["lib/a.ts", "components/b.tsx"]), []);
});

test("explicit paths are validated and normalised", () => {
  assert.deepEqual(parseExplicitPaths("/a, /b/ /a"), ["/a", "/b"]);
  assert.deepEqual(parseExplicitPaths(""), []);
  for (const bad of ["a", "/a/../b", "https://evil.test/x", "//evil", "/a?x=1"]) {
    assert.throws(() => parseExplicitPaths(bad), /invalid path/, bad);
  }
});

test("urls are absolute on the site origin", () => {
  assert.deepEqual(toUrls(["/", "/x"], "https://signalaf.com"), [
    "https://signalaf.com/",
    "https://signalaf.com/x",
  ]);
});

test("CLI: explicit paths bypass the sweep cap", () => {
  const r = spawnSync(
    "node",
    [".github/scripts/indexnow-changed-routes.mjs", "--paths", "/p0,/p1,/p2"],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).length, 3);
});

test("CLI: >25 changed routes -> [] on stdout and a ::warning:: on stderr", () => {
  const script = new URL("../../.github/scripts/indexnow-changed-routes.mjs", import.meta.url).pathname;
  const dir = mkdtempSync(join(tmpdir(), "indexnow-"));
  const git = (...a) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(join(dir, "README"), "x");
  git("add", "."); git("commit", "-q", "-m", "a");
  const base = git("rev-parse", "HEAD").stdout.trim();
  for (let i = 0; i < 26; i++) {
    mkdirSync(join(dir, `app/p${i}`), { recursive: true });
    writeFileSync(join(dir, `app/p${i}/page.tsx`), "x");
  }
  git("add", "."); git("commit", "-q", "-m", "b");
  const head = git("rev-parse", "HEAD").stdout.trim();
  const r = spawnSync("node", [script, "--base", base, "--head", head], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), []);
  assert.match(r.stderr, /^::warning::IndexNow: 26 page routes/);
});
