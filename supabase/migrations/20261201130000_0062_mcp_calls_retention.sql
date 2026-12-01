-- 0062: bounded forensic retention for exchange_mcp_calls (FIX-06). NOT APPLIED.
--
--   1. server_id accepts 'analyst' (Analyst pre-handler rejection rows).
--   2. exchange_mcp_calls_daily: permanent, tiny daily rollup (no ip_hash, no
--      per-request ids) so long-range trends survive detail deletion.
--   3. mcp_calls_retention(): rolls up then deletes detail rows older than
--      p_keep_days (default 45, target >= 30), in batches, and enforces a hard
--      row ceiling (p_max_rows, default 500000 ~= 300 MB at ~591 B/row incl.
--      indexes) to protect the Supabase free-plan 500 MB cap during a flood.
--      Under a flood the ceiling wins over the 45-day window (oldest rows go).
--   4. pg_cron job 'mcp-calls-retention' daily 03:41 UTC (pg_cron is already
--      installed on this project).
-- FORENSIC FLOOR (orchestrator, 2026-12-01): rows written before
-- 2026-12-02T00:00Z are the frozen evidence for the Nov 2026 MCP traffic
-- investigation (REPORT.md) and are NEVER deleted by this function, by age or
-- by the row ceiling. Retention applies only to rows written after that date.
-- Removing this floor requires an explicit owner decision.
-- Rollback: select cron.unschedule('mcp-calls-retention'); drop function
-- public.mcp_calls_retention(int,bigint); drop table public.exchange_mcp_calls_daily;
-- (the server_id CHECK widening is harmless to keep).
-- Note: DELETE frees space for reuse, not to the OS; plateau is the goal, run
-- VACUUM FULL manually in a quiet window only if a one-time shrink is wanted.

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
CREATE POLICY mcp_calls_daily_service ON public.exchange_mcp_calls_daily
  FOR ALL TO service_role USING (true) WITH CHECK (true);
COMMENT ON TABLE public.exchange_mcp_calls_daily IS
  'Daily rollup of exchange_mcp_calls kept after detail rows are deleted (retention fn mcp_calls_retention). Aggregates only.';

CREATE OR REPLACE FUNCTION public.mcp_calls_retention(p_keep_days int DEFAULT 45, p_max_rows bigint DEFAULT 500000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cutoff timestamptz := date_trunc('day', now() - make_interval(days => GREATEST(p_keep_days, 30)));
  v_protect_before constant timestamptz := '2026-12-02T00:00:00Z';
  v_deleted bigint := 0; v_batch bigint; v_over bigint; v_capped bigint := 0;
BEGIN
  -- Roll up whole days older than the cutoff (idempotent upsert).
  INSERT INTO exchange_mcp_calls_daily AS d
    (day, server_id, operation, result, error_code, tool_name, calls, distinct_ip_hashes, avg_duration_ms)
  SELECT (occurred_at AT TIME ZONE 'UTC')::date, server_id, operation, result,
         COALESCE(error_code, ''), COALESCE(tool_name, ''),
         count(*), count(DISTINCT ip_hash), avg(duration_ms)::int
  FROM exchange_mcp_calls WHERE occurred_at < v_cutoff AND occurred_at >= v_protect_before
  GROUP BY 1,2,3,4,5,6
  ON CONFLICT (day, server_id, operation, result, error_code, tool_name)
  DO UPDATE SET calls = GREATEST(d.calls, EXCLUDED.calls),
                distinct_ip_hashes = GREATEST(d.distinct_ip_hashes, EXCLUDED.distinct_ip_hashes),
                avg_duration_ms = COALESCE(EXCLUDED.avg_duration_ms, d.avg_duration_ms);

  LOOP
    DELETE FROM exchange_mcp_calls WHERE id IN (
      SELECT id FROM exchange_mcp_calls WHERE occurred_at < v_cutoff AND occurred_at >= v_protect_before LIMIT 20000);
    GET DIAGNOSTICS v_batch = ROW_COUNT;
    v_deleted := v_deleted + v_batch;
    EXIT WHEN v_batch < 20000;
  END LOOP;

  -- Hard ceiling (flood protection): drop oldest rows beyond p_max_rows.
  SELECT count(*) - p_max_rows INTO v_over FROM exchange_mcp_calls WHERE occurred_at >= v_protect_before;
  IF v_over > 0 THEN
    DELETE FROM exchange_mcp_calls WHERE id IN (
      SELECT id FROM exchange_mcp_calls WHERE occurred_at >= v_protect_before ORDER BY occurred_at ASC LIMIT v_over);
    GET DIAGNOSTICS v_capped = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object('cutoff', v_cutoff, 'protected_before', v_protect_before, 'deleted_by_age', v_deleted, 'deleted_by_cap', v_capped);
END $$;
REVOKE ALL ON FUNCTION public.mcp_calls_retention(int, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_calls_retention(int, bigint) TO service_role;

DO $$
BEGIN
  PERFORM cron.unschedule('mcp-calls-retention') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mcp-calls-retention');
  PERFORM cron.schedule('mcp-calls-retention', '41 3 * * *', $c$select public.mcp_calls_retention();$c$);
END $$;
