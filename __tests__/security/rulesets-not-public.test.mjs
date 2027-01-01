import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const read = (p) => readFileSync(new URL(`../../supabase/${p}`, import.meta.url), "utf8");
// Comments hold the rollback statements, so only executable SQL is checked.
const sql = (text) => text.replace(/--.*$/gm, "");

const GRANTS_PUBLIC_READ =
  /(CREATE\s+POLICY[^;]*\bON\s+(public\.)?rulesets\b[^;]*;)|(GRANT[^;]*\bON\s+(TABLE\s+)?(public\.)?rulesets\b[^;]*\b(anon|authenticated)\b[^;]*;)/i;

test("policies.sql does not reopen public read on rulesets", () => {
  assert.doesNotMatch(sql(read("policies.sql")), GRANTS_PUBLIC_READ);
});

test("0071 closes public read and no later migration reopens it", () => {
  const files = readdirSync(new URL("../../supabase/migrations/", import.meta.url)).sort();
  const at = files.findIndex((f) => f.includes("0071_close_rulesets_public_read"));
  assert.notEqual(at, -1);
  const closing = sql(read(`migrations/${files[at]}`));
  assert.match(closing, /DROP POLICY IF EXISTS p_rulesets_public_select ON public\.rulesets;/);
  assert.match(closing, /REVOKE SELECT ON public\.rulesets FROM anon, authenticated;/);
  for (const f of files.slice(at)) {
    assert.doesNotMatch(sql(read(`migrations/${f}`)), GRANTS_PUBLIC_READ, f);
  }
});
