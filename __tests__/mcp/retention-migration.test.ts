// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const dir = join(__dirname, "..", "..", "supabase", "migrations");
const read = (prefix: string) => readFileSync(join(dir, readdirSync(dir).find((f) => f.startsWith(prefix))!), "utf8");
const sql = read("20261202000200_0062");

describe("migration 0062 (retention)", () => {
  const rollupFn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.mcp_calls_rollup_delete"), sql.indexOf("CREATE OR REPLACE FUNCTION public.mcp_calls_retention("));
  const retentionFn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.mcp_calls_retention("), sql.indexOf("CREATE OR REPLACE FUNCTION public.mcp_calls_retention_dry_run"));
  const dryRunFn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.mcp_calls_retention_dry_run"), sql.indexOf("REVOKE ALL ON FUNCTION public.mcp_calls_retention_dry_run"));
  it("keeps the forensic floor on every delete and on the ceiling count", () => {
    expect(sql).toContain("v_protect_before constant timestamptz := '2026-12-02T00:00:00Z'");
    // exactly one DELETE in the file, inside the shared rollup function, bounded below by the floor argument
    expect(sql.split("DELETE FROM exchange_mcp_calls WHERE id IN (").length - 1).toBe(1);
    expect(rollupFn).toContain("WHERE occurred_at >= p_floor AND occurred_at < p_before");
    expect(retentionFn).toContain("mcp_calls_rollup_delete('age', v_protect_before, v_cutoff, 20000)");
    expect(retentionFn).toContain("mcp_calls_rollup_delete('cap', v_protect_before, now() - v_min_age,");
  });
  it("the day cutoff is computed in UTC, not the session time zone", () => {
    expect(sql).toMatch(/date_trunc\('day', \(now\(\) AT TIME ZONE 'UTC'\)/);
  });
  it("every delete (age and ceiling) is rolled up additively in the same statement, by one shared definition", () => {
    expect(sql.match(/WITH del AS \(/g)!.length).toBe(1);
    expect(rollupFn).toContain("calls = d.calls + EXCLUDED.calls");
    expect(rollupFn).toContain("requests = d.requests + EXCLUDED.requests");
    expect(sql).not.toContain("GREATEST(d.calls");
  });
  it("rollups keep weighted request counts and the traffic class (rejections stay separable)", () => {
    expect(sql).toContain("PRIMARY KEY (day, server_id, operation, result, error_code, tool_name, traffic)");
    expect(rollupFn).toContain("sum(mcp_call_request_weight(metadata))");
    expect(rollupFn).toContain("WHEN metadata->>'rejection' = 'true' THEN 'rejected'");
    // the weight is the summary RPC's weighting (0063), verbatim
    const s63 = read("20261202000300_0063");
    expect(s63).toContain("COALESCE(metadata->>'suppressed_count', '') ~ '^[0-9]+$'");
    expect(sql).toContain("CASE WHEN COALESCE(p_metadata->>'suppressed_count', '') ~ '^[0-9]+$'");
    expect(s63).toContain("THEN (metadata->>'suppressed_count')::bigint ELSE 1 END");
    expect(sql).toContain("THEN (p_metadata->>'suppressed_count')::bigint ELSE 1 END");
  });
  it("ceiling counts only post-floor rows (default 300000), no byte estimate, and never deletes rows newer than 7 days; cap firing is logged", () => {
    expect(sql).toMatch(/CEILING SEMANTICS/);
    expect(sql).not.toMatch(/p_row_bytes|p_max_table_bytes|v_frozen \*/);
    expect(sql).toContain("p_max_rows bigint DEFAULT 300000");
    expect(sql).toContain("v_ceiling := GREATEST(p_max_rows, 0);");
    expect(sql).toContain("count(*) FILTER (WHERE occurred_at >= v_protect_before)");
    expect(sql).toContain("v_min_age constant interval := interval '7 days'");
    expect(sql).toContain("cap_fired");
    expect(sql).toContain("mcp_calls_retention_runs");
  });
  it("a read-only dry run exists, and the migration does NOT schedule deletion", () => {
    expect(dryRunFn).toContain("STABLE");
    expect(dryRunFn).not.toMatch(/\b(DELETE|INSERT|UPDATE)\b/);
    expect(dryRunFn).toContain("'reconstructable_total'");
    const executable = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(executable).not.toContain("cron.schedule(");
    expect(executable).toContain("cron.unschedule('mcp-calls-retention')");
  });
  it("re-runnable and safe without pg_cron", () => {
    expect(sql).toContain("DROP POLICY IF EXISTS mcp_calls_daily_service");
    expect(sql).toContain("DROP FUNCTION IF EXISTS public.mcp_calls_retention(int, bigint);");
    expect(sql).toMatch(/IF EXISTS \(SELECT 1 FROM pg_extension WHERE extname = 'pg_cron'\)/);
    // cron.* is only called through EXECUTE inside the guarded block
    expect(sql).not.toMatch(/^\s*PERFORM cron\./m);
  });
  it("rollup keys are bounded (known+charset-safe tool_name else unknown_tool; error_code clipped), and delete returns metadata", () => {
    expect(sql).toContain("metadata->>'mcp_tool_known' = 'true' AND tool_name ~ '^[A-Za-z0-9_.:-]{1,64}$'");
    expect(sql).toContain("ELSE 'unknown_tool' END");
    expect(sql).toContain("left(COALESCE(error_code, ''), 64)");
    expect(sql.match(/RETURNING occurred_at, server_id, operation, result, error_code, tool_name, metadata,/g)!.length).toBe(1);
  });
  it("function stays service_role only", () => {
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.mcp_calls_retention(int, bigint) FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("SECURITY DEFINER");
  });
});

describe("migration 0063 (summary excludes rejections)", () => {
  const s63 = read("20261202000300_0063");
  it("drops rejection rows from every total and reports them weighted by suppressed_count", () => {
    expect(s63).toContain("metadata->>'rejection', 'false') <> 'true'");
    expect(s63).toContain("suppressed_count");
    expect(s63).toContain("'rejections'");
  });
  it("by_tool / by_domain aggregate bounded keys (unknown_tool / invalid, top 50)", () => {
    expect(s63).toContain("ELSE 'unknown_tool' END AS k");
    expect(s63).toContain("ELSE 'invalid' END AS k");
    expect(s63.match(/LIMIT 50/g)!.length).toBe(2);
  });
  it("the rejections block honours the same domain / transport / tool / result filters as the totals", () => {
    const rej = s63.slice(s63.indexOf("rejected AS ("), s63.indexOf("totals AS ("));
    for (const f of ["p_domain    IS NULL OR target_domain = p_domain", "p_transport IS NULL OR transport      = p_transport",
      "p_tool      IS NULL OR tool_name      = p_tool", "p_result    IS NULL OR result         = p_result"]) {
      expect(rej).toContain(f);
    }
  });
  it("keeps the 0043 signature (CREATE OR REPLACE, same arguments)", () => {
    expect(s63).toContain("CREATE OR REPLACE FUNCTION mcp_observability_summary(");
    expect(s63).toContain("p_result      TEXT         DEFAULT NULL");
  });
});

describe("migration 0061 (monitor state)", () => {
  it("is idempotent", () => expect(read("20261202000100_0061")).toContain("CREATE TABLE IF NOT EXISTS"));
});
