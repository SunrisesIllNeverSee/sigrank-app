/**
 * __tests__/seo/plugin-claude-directory-link.test.mjs
 *
 * The /plugin page sends Claude users to Claude's directory first, keeps the
 * manual setup as a backup, and the click fires claude_directory_click.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

async function source(path) {
  return readFile(new URL(`../../${path}`, import.meta.url), "utf8");
}

test("plugin page puts the directory before the manual setup", async () => {
  const page = await source("app/plugin/page.tsx");
  const link = page.indexOf("<ClaudeDirectoryLink />");
  const manual = page.indexOf("/plugin marketplace add");
  assert.ok(link > 0 && manual > 0);
  assert.ok(link < manual);
  assert.ok(page.includes("Add custom connector"));
});

test("link opens the directory safely and tracks clicks", async () => {
  const src = await source("components/plugin/ClaudeDirectoryLink.tsx");
  assert.match(src, /CLAUDE_DIRECTORY_URL = "https:\/\/claude\.ai\/directory/);
  assert.ok(src.includes("href={CLAUDE_DIRECTORY_URL}"));
  assert.match(src, /rel="noopener noreferrer"/);
  assert.ok(src.includes("track.claudeDirectoryClicked"));
  assert.ok((await source("lib/infra/posthog/events.ts")).includes('"claude_directory_click"'));
});

test("read-only tool count in the admin section matches the tool table", async () => {
  const page = await source("app/plugin/page.tsx");
  const words = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
  const count = (page.match(/access: "Read-only"/g) ?? []).length;
  assert.ok(page.includes(`${words[count]} tools are read-only`));
});
