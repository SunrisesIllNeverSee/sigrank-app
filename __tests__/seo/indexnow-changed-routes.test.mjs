/**
 * __tests__/seo/indexnow-changed-routes.test.mjs
 *
 * Route mapping for the post-deploy IndexNow workflow
 * (.github/workflows/indexnow-on-deploy.yml). Real module, not a mirror.
 *
 *   node --experimental-strip-types --test __tests__/seo/indexnow-changed-routes.test.mjs
 */
import { test } from "node:test";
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
