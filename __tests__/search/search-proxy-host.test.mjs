import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The analytics worker picks its AI Search index from X-Original-Host.
// sigeconomy.com is retired (2026-11-11); its index returns sigeconomy.com links.
test("/api/search proxy asks the worker for the signalaf.com index", () => {
  const proxy = readFileSync(new URL("../../proxy.ts", import.meta.url), "utf8");
  assert.match(proxy, /"X-Original-Host": "signalaf\.com"/);
  assert.doesNotMatch(proxy, /"X-Original-Host": "sigeconomy\.com"/);
});
