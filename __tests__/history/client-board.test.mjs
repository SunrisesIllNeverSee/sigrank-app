/**
 * __tests__/history/client-board.test.mjs
 *
 * toClientBoard trims unused columns from the payload sent to the client
 * island without touching any field a history component reads, and the
 * dropped fields really are unread (static scan of the island's sources).
 *
 *   node --experimental-strip-types --test __tests__/history/client-board.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseHistoricalBoard } from "../../lib/history/parse.ts";
import { toClientBoard, UNUSED_CLIENT_FIELDS } from "../../lib/history/client-board.ts";

const raw = JSON.parse(readFileSync("data/history/board-all_time-2026-07-31.json", "utf8"));
const manifest = JSON.parse(readFileSync("data/history/manifest.json", "utf8"));
const full = parseHistoricalBoard(raw, manifest);

test("every row survives; only unused fields are dropped", () => {
  const slim = toClientBoard(full);
  assert.equal(slim.entries.length, 1642);
  assert.deepStrictEqual(slim.meta, full.meta);
  slim.entries.forEach((e, i) => {
    const expected = { ...full.entries[i] };
    for (const k of UNUSED_CLIENT_FIELDS) delete expected[k];
    assert.deepStrictEqual(e, expected);
  });
});

test("does not mutate the cached full board", () => {
  toClientBoard(full);
  assert.ok("scaleV" in full.entries[0]);
});

test("payload is materially smaller than the full rows", () => {
  const a = JSON.stringify(full.entries).length;
  const b = JSON.stringify(toClientBoard(full).entries).length;
  assert.ok(b < a * 0.85, `${b} vs ${a}`);
});

function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(p) ? [p] : [];
  });
}

test("no island component reads a dropped field", () => {
  const src = [...files("components/history"), "lib/history/compare.ts", "lib/history/format.ts"]
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
  for (const k of UNUSED_CLIENT_FIELDS) {
    assert.ok(!new RegExp(`(\\.|\\?\\.|\\[["'])${k}\\b`).test(src), `${k} is read`);
  }
});
