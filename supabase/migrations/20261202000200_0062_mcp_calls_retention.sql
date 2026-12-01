-- 0062: bounded forensic retention for exchange_mcp_calls (FIX-06). NOT APPLIED.
-- Re-runnable (idempotent) and safe where pg_cron is absent (local reset, CI shadow DB).
--
--   1. server_id accepts 'analyst' (Analyst pre-handler rejection rows).
--   2. exchange_mcp_calls_daily: permanent, tiny daily rollup (no ip_hash, no
--      per-request ids) so long-range trends survive detail deletion.
--   3. mcp_calls_retention(): deletes detail rows older than p_keep_days
--      (default 45, minimum 30) in batches and enforces a ceiling on
--      post-floor rows to protect the Supabase free-plan 500 MB cap during a flood.
--      EVERY deleted row, by age or by ceiling, is rolled up into the daily table
--      in the same statement (additive, exactly once), so the 30-day trend
--      promise survives a flood: ceiling deletes lose per-request detail but
--      never the aggregate.
--   4. pg_cron job 'mcp-calls-retention' daily 03:41 UTC when pg_cron exists.
--
-- CEILING SEMANTICS (explicit, R01 M5):
--   * Rows written before the forensic floor are FROZEN: never counted toward the
--     ceiling, never deleted. The ceiling counts ONLY post-floor rows.
--   * Simple rule: if post-floor rows exceed p_max_rows (default 300000, about
--     180 MB at ~600 B/row incl. indexes), the OLDEST post-floor rows over the
--     limit are rolled up and deleted. There is no byte estimate, so frozen
--     rows can never push the ceiling to 0.
--   * Rows newer than 7 days are NEVER deleted by the ceiling (minimum
--     per-request evidence window), so a flood can exceed the ceiling until the
--     rows age past 7 days. Each run is logged in mcp_calls_retention_runs; the
--     persistence-check cron emails when a run had to cap (cap_fired).
--   * The job runs once a day; a flood between two runs can exceed the ceiling
--     (per-instance rejection budgets do not bound it globally, see
--     lib/mcp/rejection-telemetry.ts).
-- BOUNDED ROLLUP KEYS (R01 M1): tool_name is kept only when the row was a known tool
-- (metadata.mcp_tool_known = 'true') and charset-safe, else 'unknown_tool';
-- error_code is clipped to 64 chars. The daily table's primary key therefore has a
-- bounded key space no matter what clients sent.
-- FORENSIC FLOOR (orchestrator, 2026-12-01): rows written before
-- 2026-12-02T00:00Z are the frozen evidence for the Nov 2026 MCP traffic
-- investigation (REPORT.md) and are NEVER deleted by this function, by age or
-- by the row ceiling. Retention applies only to rows written after that date.
-- Removing this floor requires an explicit owner decision.
-- Rollback: select cron.unschedule('mcp-calls-retention'); drop function
-- public.mcp_calls_retention(int,bigint); drop table
-- public.mcp_calls_retention_runs, public.exchange_mcp_calls_daily;
-- (the server_id CHECK widening is harmless to keep).
-- Note: DELETE frees space for reuse, not to the OS; plateau is the goal, run
-- VACUUM FULL manually in a quiet window only if a one-time shrink is wanted.
-- Daily rollup caveat: distinct_ip_hashes is the max seen in any single batch
-- (a lower bound), avg_duration_ms is call-weighted across batches.

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'public.exchange_mcp_calls'::regclass AND con.contype = 'c'
      AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a
                              WHERE a.attrelid = con.conrelid AND a.attname = 'server_id')]
  LOOP
    EXECUTE format('ALTER TABLE public.exchange_mcp_calls DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.exchange_mcp_calls DROP CONSTRAINT IF EXISTS exchange_mcp_calls_server_id_check;
ALTER TABLE public.exchange_mcp_calls ADD CONSTRAINT exchange_mcp_calls_server_id_check
  CHECK (server_id IN ('sigrank', 'contribution-exchange', 'analyst'));

CREATE TABLE IF NOT EXISTS public.exchange_mcp_calls_daily (
  day          date    NOT NULL,
  server_id    text    NOT NULL,
  operation    text    NOT NULL,
  result       text    NOT NULL,
  error_code   text    NOT NULL DEFAULT '',
  tool_name    text    NOT NULL DEFAULT '',
  calls        bigint  NOT NULL,
  distinct_ip_hashes integer NOT NULL DEFAULT 0,
  avg_duration_ms integer,
  PRIMARY KEY (day, server_id, operation, result, error_code, tool_name)
);
ALTER TABLE public.exchange_mcp_calls_daily ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS mcp_calls_daily_service ON public.exchange_mcp_calls_daily;
CREATE POLICY mcp_calls_daily_service ON public.exchange_mcp_calls_daily
  FOR ALL TO service_role USING (true) WITH CHECK (true);
COMMENT ON TABLE public.exchange_mcp_calls_daily IS
  'Daily rollup of exchange_mcp_calls kept after detail rows are deleted (retention fn mcp_calls_retention). Aggregates only.';

CREATE TABLE IF NOT EXISTS public.mcp_calls_retention_runs (
  id      bigserial PRIMARY KEY,
  ran_at  timestamptz NOT NULL DEFAULT now(),
  result  jsonb NOT NULL
);
ALTER TABLE public.mcp_calls_retention_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS mcp_calls_retention_runs_service ON public.mcp_calls_retention_runs;
CREATE POLICY mcp_calls_retention_runs_service ON public.mcp_calls_retention_runs
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Replaces earlier signatures if a previous draft was applied.
DROP FUNCTION IF EXISTS public.mcp_calls_retention(int, bigint);
DROP FUNCTION IF EXISTS public.mcp_calls_retention(int, bigint, bigint, int);

CREATE OR REPLACE FUNCTION public.mcp_calls_retention(
  p_keep_days int DEFAULT 45,
  p_max_rows bigint DEFAULT 300000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- UTC day boundary regardless of the session TimeZone.
  v_cutoff timestamptz := (date_trunc('day', (now() AT TIME ZONE 'UTC') - make_interval(days => GREATEST(p_keep_days, 30))) AT TIME ZONE 'UTC');
  v_protect_before constant timestamptz := '2026-12-02T00:00:00Z';
  v_deleted bigint := 0; v_batch bigint; v_capped bigint := 0;
  v_frozen bigint; v_deletable bigint; v_ceiling bigint; v_over bigint; v_take bigint;
  v_min_age constant interval := interval '7 days';
  v_result jsonb;
BEGIN
  -- 1. Age deletes: batches are rolled up in the same statement that deletes them (exactly once).
  LOOP
    WITH del AS (
      DELETE FROM exchange_mcp_calls WHERE id IN (
        SELECT id FROM exchange_mcp_calls
        WHERE occurred_at < v_cutoff AND occurred_at >= v_protect_before LIMIT 20000)
      RETURNING occurred_at, server_id, operation, result, error_code, tool_name, metadata, ip_hash, duration_ms
    ), up AS (
      INSERT INTO exchange_mcp_calls_daily AS d
        (day, server_id, operation, result, error_code, tool_name, calls, distinct_ip_hashes, avg_duration_ms)
      SELECT (occurred_at AT TIME ZONE 'UTC')::date, server_id, operation, result,
             left(COALESCE(error_code, ''), 64),
             CASE WHEN tool_name IS NULL THEN ''
                  WHEN metadata->>'mcp_tool_known' = 'true' AND tool_name ~ '^[A-Za-z0-9_.:-]{1,64}$' THEN tool_name
                  ELSE 'unknown_tool' END,
             count(*), count(DISTINCT ip_hash), avg(duration_ms)::int
      FROM del GROUP BY 1,2,3,4,5,6
      ON CONFLICT (day, server_id, operation, result, error_code, tool_name)
      DO UPDATE SET calls = d.calls + EXCLUDED.calls,
                    distinct_ip_hashes = GREATEST(d.distinct_ip_hashes, EXCLUDED.distinct_ip_hashes),
                    avg_duration_ms = CASE
                      WHEN d.avg_duration_ms IS NULL THEN EXCLUDED.avg_duration_ms
                      WHEN EXCLUDED.avg_duration_ms IS NULL THEN d.avg_duration_ms
                      ELSE ((d.avg_duration_ms::bigint * d.calls + EXCLUDED.avg_duration_ms::bigint * EXCLUDED.calls)
                            / (d.calls + EXCLUDED.calls))::int END
      RETURNING 1
    )
    SELECT count(*) INTO v_batch FROM del;
    v_deleted := v_deleted + v_batch;
    EXIT WHEN v_batch < 20000;
  END LOOP;

  -- 2. Ceiling on post-floor rows only (frozen rows are excluded from the count and never deleted).
  --    Rows newer than v_min_age are never deleted here.
  SELECT count(*) FILTER (WHERE occurred_at <  v_protect_before),
         count(*) FILTER (WHERE occurred_at >= v_protect_before)
    INTO v_frozen, v_deletable FROM exchange_mcp_calls;
  v_ceiling := GREATEST(p_max_rows, 0);
  v_over := v_deletable - v_ceiling;
  WHILE v_over > 0 LOOP
    v_take := LEAST(v_over, 20000);
    WITH del AS (
      DELETE FROM exchange_mcp_calls WHERE id IN (
        SELECT id FROM exchange_mcp_calls
        WHERE occurred_at >= v_protect_before AND occurred_at < now() - v_min_age
        ORDER BY occurred_at ASC LIMIT v_take)
      RETURNING occurred_at, server_id, operation, result, error_code, tool_name, metadata, ip_hash, duration_ms
    ), up AS (
      INSERT INTO exchange_mcp_calls_daily AS d
        (day, server_id, operation, result, error_code, tool_name, calls, distinct_ip_hashes, avg_duration_ms)
      SELECT (occurred_at AT TIME ZONE 'UTC')::date, server_id, operation, result,
             left(COALESCE(error_code, ''), 64),
             CASE WHEN tool_name IS NULL THEN ''
                  WHEN metadata->>'mcp_tool_known' = 'true' AND tool_name ~ '^[A-Za-z0-9_.:-]{1,64}$' THEN tool_name
                  ELSE 'unknown_tool' END,
             count(*), count(DISTINCT ip_hash), avg(duration_ms)::int
      FROM del GROUP BY 1,2,3,4,5,6
      ON CONFLICT (day, server_id, operation, result, error_code, tool_name)
      DO UPDATE SET calls = d.calls + EXCLUDED.calls,
                    distinct_ip_hashes = GREATEST(d.distinct_ip_hashes, EXCLUDED.distinct_ip_hashes),
                    avg_duration_ms = CASE
                      WHEN d.avg_duration_ms IS NULL THEN EXCLUDED.avg_duration_ms
                      WHEN EXCLUDED.avg_duration_ms IS NULL THEN d.avg_duration_ms
                      ELSE ((d.avg_duration_ms::bigint * d.calls + EXCLUDED.avg_duration_ms::bigint * EXCLUDED.calls)
                            / (d.calls + EXCLUDED.calls))::int END
      RETURNING 1
    )
    SELECT count(*) INTO v_batch FROM del;
    EXIT WHEN v_batch = 0;
    v_capped := v_capped + v_batch;
    v_over := v_over - v_batch;
  END LOOP;

  v_result := jsonb_build_object(
    'cutoff', v_cutoff, 'protected_before', v_protect_before,
    'deleted_by_age', v_deleted, 'deleted_by_cap', v_capped,
    'cap_fired', v_capped > 0,
    'frozen_rows', v_frozen, 'deletable_rows_before_cap', v_deletable, 'effective_ceiling', v_ceiling,
    'table_bytes', pg_total_relation_size('public.exchange_mcp_calls'));
  IF v_capped > 0 THEN
    RAISE WARNING 'mcp_calls_retention: ceiling fired, % rows rolled up and deleted early (ceiling %)', v_capped, v_ceiling;
  END IF;
  INSERT INTO mcp_calls_retention_runs (result) VALUES (v_result);
  DELETE FROM mcp_calls_retention_runs WHERE ran_at < now() - interval '90 days';
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.mcp_calls_retention(int, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_calls_retention(int, bigint) TO service_role;

-- Schedule only where pg_cron exists (absent in local reset / CI shadow DBs).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    EXECUTE $c$SELECT cron.unschedule('mcp-calls-retention') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mcp-calls-retention')$c$;
    EXECUTE $c$SELECT cron.schedule('mcp-calls-retention', '41 3 * * *', 'select public.mcp_calls_retention();')$c$;
  ELSE
    RAISE NOTICE 'pg_cron not installed: mcp-calls-retention not scheduled';
  END IF;
END $$;
