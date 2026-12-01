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
  it("R01 M5: ceiling counts only post-floor rows (default 300000), no byte estimate, and never deletes rows newer than 7 days; cap firing is logged", () => {
    expect(sql).toMatch(/CEILING SEMANTICS/);
    expect(sql).not.toMatch(/p_row_bytes|p_max_table_bytes|v_frozen \*/);
    expect(sql).toContain("p_max_rows bigint DEFAULT 300000");
    expect(sql).toContain("v_ceiling := GREATEST(p_max_rows, 0);");
    expect(sql).toContain("count(*) FILTER (WHERE occurred_at >= v_protect_before)");
    expect(sql).toContain("v_min_age constant interval := interval '7 days'");
    const ceilingDelete = sql.split("DELETE FROM exchange_mcp_calls WHERE id IN (")[2].slice(0, 400);
    expect(ceilingDelete).toContain("occurred_at >= v_protect_before AND occurred_at < now() - v_min_age");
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
  it("R01 M1: rollup keys are bounded (known+charset-safe tool_name else unknown_tool; error_code clipped), and delete returns metadata", () => {
    expect(sql).toContain("metadata->>'mcp_tool_known' = 'true' AND tool_name ~ '^[A-Za-z0-9_.:-]{1,64}$'");
    expect(sql).toContain("ELSE 'unknown_tool' END");
    expect(sql).toContain("left(COALESCE(error_code, ''), 64)");
    expect(sql.match(/RETURNING occurred_at, server_id, operation, result, error_code, tool_name, metadata,/g)!.length).toBe(2);
  });
  it("function stays service_role only", () => {
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.mcp_calls_retention(int, bigint) FROM PUBLIC, anon, authenticated");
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
  it("R01 m4: by_tool / by_domain aggregate bounded keys (unknown_tool / invalid, top 50)", () => {
    expect(s63).toContain("ELSE 'unknown_tool' END AS k");
    expect(s63).toContain("ELSE 'invalid' END AS k");
    expect(s63.match(/LIMIT 50/g)!.length).toBe(2);
  });
  it("keeps the 0043 signature (CREATE OR REPLACE, same arguments)", () => {
    expect(s63).toContain("CREATE OR REPLACE FUNCTION mcp_observability_summary(");
    expect(s63).toContain("p_result      TEXT         DEFAULT NULL");
  });
});

describe("migration 0061 (monitor state)", () => {
  it("is idempotent", () => expect(read("20261201120000_0061")).toContain("CREATE TABLE IF NOT EXISTS"));
});
