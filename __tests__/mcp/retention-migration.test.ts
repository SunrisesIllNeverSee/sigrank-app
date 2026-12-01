// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const dir = join(__dirname, "..", "..", "supabase", "migrations");
const read = (prefix: string) => readFileSync(join(dir, readdirSync(dir).find((f) => f.startsWith(prefix))!), "utf8");
const sql = read("20261201130000_0062");

describe("migration 0062 (retention)", () => {
  it("keeps the forensic floor on every delete and on the ceiling count", () => {
    expect(sql).toContain("v_protect_before constant timestamptz := '2026-12-02T00:00:00Z'");
    const deletes = sql.split("DELETE FROM exchange_mcp_calls WHERE id IN (").slice(1);
    expect(deletes.length).toBe(2);
    for (const d of deletes) expect(d.slice(0, 260)).toContain("occurred_at >= v_protect_before");
  });
  it("m1: the day cutoff is computed in UTC, not the session time zone", () => {
    expect(sql).toMatch(/date_trunc\('day', \(now\(\) AT TIME ZONE 'UTC'\)/);
  });
  it("M8: every delete (age and ceiling) is rolled up additively in the same statement", () => {
    expect(sql.match(/WITH del AS \(/g)!.length).toBe(2);
    expect(sql.match(/calls = d\.calls \+ EXCLUDED\.calls/g)!.length).toBe(2);
    expect(sql).not.toContain("GREATEST(d.calls");
  });
  it("M8: ceiling semantics are explicit and include frozen rows via the byte budget; cap firing is logged", () => {
    expect(sql).toMatch(/CEILING SEMANTICS/);
    expect(sql).toContain("v_frozen * p_row_bytes");
    expect(sql).toContain("cap_fired");
    expect(sql).toContain("mcp_calls_retention_runs");
  });
  it("m2: re-runnable and safe without pg_cron", () => {
    expect(sql).toContain("DROP POLICY IF EXISTS mcp_calls_daily_service");
    expect(sql).toContain("DROP FUNCTION IF EXISTS public.mcp_calls_retention(int, bigint);");
    expect(sql).toMatch(/IF EXISTS \(SELECT 1 FROM pg_extension WHERE extname = 'pg_cron'\)/);
    // cron.* is only called through EXECUTE inside the guarded block
    expect(sql).not.toMatch(/^\s*PERFORM cron\./m);
  });
  it("function stays service_role only", () => {
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.mcp_calls_retention(int, bigint, bigint, int) FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("SECURITY DEFINER");
  });
});

describe("migration 0063 (summary excludes rejections)", () => {
  const s63 = read("20261201140000_0063");
  it("drops rejection rows from every total and reports them weighted by suppressed_count", () => {
    expect(s63).toContain("metadata->>'rejection', 'false') <> 'true'");
    expect(s63).toContain("suppressed_count");
    expect(s63).toContain("'rejections'");
  });
  it("keeps the 0043 signature (CREATE OR REPLACE, same arguments)", () => {
    expect(s63).toContain("CREATE OR REPLACE FUNCTION mcp_observability_summary(");
    expect(s63).toContain("p_result      TEXT         DEFAULT NULL");
  });
});

describe("migration 0061 (monitor state)", () => {
  it("is idempotent", () => expect(read("20261201120000_0061")).toContain("CREATE TABLE IF NOT EXISTS"));
});
