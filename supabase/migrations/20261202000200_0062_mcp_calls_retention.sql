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
--   4. NOT SCHEDULED by this migration (correction round 2026-12-02). Run
--      public.mcp_calls_retention_dry_run() first; the owner then schedules
--      the job explicitly (statement at the end of this file / RUNBOOK). An
--      earlier draft's job, if present, is unscheduled here.
--   5. WEIGHTED ROLLUP (correction round): each daily row carries
--      calls (detail rows) AND requests (rows weighted like the summary RPC,
--      0063: an aggregate rejection row stands for metadata.suppressed_count
--      requests), keyed by traffic class (metadata.sigrank_traffic: client /
--      probe / rejected / '' for legacy rows). So rejection totals, and every
--      other total, are reconstructable after deletion:
--        total(any slice) = live detail rows (weighted) + exchange_mcp_calls_daily.requests.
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
-- public.mcp_calls_retention(int,bigint), public.mcp_calls_retention_dry_run(int,bigint),
-- public.mcp_calls_rollup_delete(text,timestamptz,timestamptz,int); drop table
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
  traffic      text    NOT NULL DEFAULT '',
  calls        bigint  NOT NULL,
  requests     bigint  NOT NULL,
  distinct_ip_hashes integer NOT NULL DEFAULT 0,
  avg_duration_ms integer,
  PRIMARY KEY (day, server_id, operation, result, error_code, tool_name, traffic)
);
ALTER TABLE public.exchange_mcp_calls_daily ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS mcp_calls_daily_service ON public.exchange_mcp_calls_daily;
CREATE POLICY mcp_calls_daily_service ON public.exchange_mcp_calls_daily
  FOR ALL TO service_role USING (true) WITH CHECK (true);
COMMENT ON TABLE public.exchange_mcp_calls_daily IS
  'Daily rollup of exchange_mcp_calls kept after detail rows are deleted (retention fn mcp_calls_retention). Aggregates only. requests = weighted like mcp_observability_summary (aggregate rejection rows count suppressed_count).';

CREATE TABLE IF NOT EXISTS public.mcp_calls_retention_runs (
  id      bigserial PRIMARY KEY,
  ran_at  timestamptz NOT NULL DEFAULT now(),
  result  jsonb NOT NULL
);
ALTER TABLE public.mcp_calls_retention_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS mcp_calls_retention_runs_service ON public.mcp_calls_retention_runs;
CREATE POLICY mcp_calls_retention_runs_service ON public.mcp_calls_retention_runs
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Request weight of one detail row. MUST stay identical to the weighting in
-- mcp_observability_summary (0063) so live + rollup totals reconcile.
CREATE OR REPLACE FUNCTION public.mcp_call_request_weight(p_metadata jsonb)
RETURNS bigint LANGUAGE sql IMMUTABLE AS $w$
  SELECT CASE WHEN COALESCE(p_metadata->>'suppressed_count', '') ~ '^[0-9]+$'
              THEN (p_metadata->>'suppressed_count')::bigint ELSE 1 END
$w$;

-- Replaces earlier signatures if a previous draft was applied.
DROP FUNCTION IF EXISTS public.mcp_calls_retention(int, bigint);
DROP FUNCTION IF EXISTS public.mcp_calls_retention(int, bigint, bigint, int);
DROP FUNCTION IF EXISTS public.mcp_calls_rollup_delete(text, timestamptz, timestamptz, int);

-- One batch: delete up to p_limit detail rows and roll them up in the SAME
-- statement (exactly once). p_mode 'age': rows in [p_floor, p_before);
-- p_mode 'cap': the oldest rows in [p_floor, p_before) (p_before = now() - 7 days).
-- The single rollup definition used by both phases.
CREATE OR REPLACE FUNCTION public.mcp_calls_rollup_delete(
  p_mode text, p_floor timestamptz, p_before timestamptz, p_limit int
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $f$
DECLARE v_n bigint;
BEGIN
  IF p_mode NOT IN ('age', 'cap') THEN RAISE EXCEPTION 'bad mode %', p_mode; END IF;
  WITH del AS (
    DELETE FROM exchange_mcp_calls WHERE id IN (
      SELECT id FROM exchange_mcp_calls
      WHERE occurred_at >= p_floor AND occurred_at < p_before
      ORDER BY CASE WHEN p_mode = 'cap' THEN occurred_at END ASC
      LIMIT p_limit)
    RETURNING occurred_at, server_id, operation, result, error_code, tool_name, metadata, ip_hash, duration_ms
  ), up AS (
    INSERT INTO exchange_mcp_calls_daily AS d
      (day, server_id, operation, result, error_code, tool_name, traffic, calls, requests, distinct_ip_hashes, avg_duration_ms)
    SELECT (occurred_at AT TIME ZONE 'UTC')::date, server_id, operation, result,
           left(COALESCE(error_code, ''), 64),
           CASE WHEN tool_name IS NULL THEN ''
                WHEN metadata->>'mcp_tool_known' = 'true' AND tool_name ~ '^[A-Za-z0-9_.:-]{1,64}$' THEN tool_name
                ELSE 'unknown_tool' END,
           CASE WHEN metadata->>'sigrank_traffic' IN ('client', 'probe', 'rejected') THEN metadata->>'sigrank_traffic'
                WHEN metadata->>'rejection' = 'true' THEN 'rejected'
                ELSE '' END,
           count(*), sum(mcp_call_request_weight(metadata)), count(DISTINCT ip_hash), avg(duration_ms)::int
    FROM del GROUP BY 1,2,3,4,5,6,7
    ON CONFLICT (day, server_id, operation, result, error_code, tool_name, traffic)
    DO UPDATE SET calls = d.calls + EXCLUDED.calls,
                  requests = d.requests + EXCLUDED.requests,
                  distinct_ip_hashes = GREATEST(d.distinct_ip_hashes, EXCLUDED.distinct_ip_hashes),
                  avg_duration_ms = CASE
                    WHEN d.avg_duration_ms IS NULL THEN EXCLUDED.avg_duration_ms
                    WHEN EXCLUDED.avg_duration_ms IS NULL THEN d.avg_duration_ms
                    ELSE ((d.avg_duration_ms::bigint * d.calls + EXCLUDED.avg_duration_ms::bigint * EXCLUDED.calls)
                          / (d.calls + EXCLUDED.calls))::int END
    RETURNING 1
  )
  SELECT count(*) INTO v_n FROM del;
  RETURN v_n;
END $f$;
REVOKE ALL ON FUNCTION public.mcp_calls_rollup_delete(text, timestamptz, timestamptz, int) FROM PUBLIC, anon, authenticated;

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
  -- UTC day boundary regardless of the session TimeZone; never fewer than 30 days kept.
  v_cutoff timestamptz := (date_trunc('day', (now() AT TIME ZONE 'UTC') - make_interval(days => GREATEST(p_keep_days, 30))) AT TIME ZONE 'UTC');
  v_protect_before constant timestamptz := '2026-12-02T00:00:00Z';
  v_min_age constant interval := interval '7 days';
  v_deleted bigint := 0; v_batch bigint; v_capped bigint := 0;
  v_frozen bigint; v_deletable bigint; v_ceiling bigint; v_over bigint;
  v_result jsonb;
BEGIN
  -- 1. Age deletes (rolled up in the same statement).
  LOOP
    v_batch := mcp_calls_rollup_delete('age', v_protect_before, v_cutoff, 20000);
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
    v_batch := mcp_calls_rollup_delete('cap', v_protect_before, now() - v_min_age, LEAST(v_over, 20000)::int);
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

-- DRY RUN: what mcp_calls_retention(p_keep_days, p_max_rows) would delete and
-- roll up right now, without changing anything (STABLE, no writes). Run this,
-- check it, and only then schedule the job. Reports, per phase, rows and
-- weighted requests, the rollup rows that would be produced, and the
-- reconstructable totals (live weighted requests + daily.requests), which must
-- be equal before and after a real run.
CREATE OR REPLACE FUNCTION public.mcp_calls_retention_dry_run(
  p_keep_days int DEFAULT 45,
  p_max_rows bigint DEFAULT 300000
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cutoff timestamptz := (date_trunc('day', (now() AT TIME ZONE 'UTC') - make_interval(days => GREATEST(p_keep_days, 30))) AT TIME ZONE 'UTC');
  v_protect_before constant timestamptz := '2026-12-02T00:00:00Z';
  v_min_age constant interval := interval '7 days';
  v_age_rows bigint; v_age_req bigint; v_age_groups bigint;
  v_frozen bigint; v_post bigint; v_over bigint; v_cap_avail bigint; v_cap_rows bigint; v_cap_req bigint;
  v_live_req bigint; v_daily_req bigint;
BEGIN
  SELECT count(*), COALESCE(sum(mcp_call_request_weight(metadata)), 0),
         count(DISTINCT ((occurred_at AT TIME ZONE 'UTC')::date, server_id, operation, result, error_code, tool_name, metadata->>'sigrank_traffic'))
    INTO v_age_rows, v_age_req, v_age_groups
    FROM exchange_mcp_calls WHERE occurred_at >= v_protect_before AND occurred_at < v_cutoff;
  SELECT count(*) FILTER (WHERE occurred_at < v_protect_before),
         count(*) FILTER (WHERE occurred_at >= v_protect_before)
    INTO v_frozen, v_post FROM exchange_mcp_calls;
  v_over := (v_post - v_age_rows) - GREATEST(p_max_rows, 0);
  SELECT count(*) INTO v_cap_avail FROM exchange_mcp_calls
    WHERE occurred_at >= GREATEST(v_protect_before, v_cutoff) AND occurred_at < now() - v_min_age;
  v_cap_rows := GREATEST(LEAST(v_over, v_cap_avail), 0);
  SELECT COALESCE(sum(w), 0) INTO v_cap_req FROM (
    SELECT mcp_call_request_weight(metadata) AS w FROM exchange_mcp_calls
    WHERE occurred_at >= GREATEST(v_protect_before, v_cutoff) AND occurred_at < now() - v_min_age
    ORDER BY occurred_at ASC LIMIT v_cap_rows) c;
  SELECT COALESCE(sum(mcp_call_request_weight(metadata)), 0) INTO v_live_req FROM exchange_mcp_calls;
  SELECT COALESCE(sum(requests), 0) INTO v_daily_req FROM exchange_mcp_calls_daily;
  RETURN jsonb_build_object(
    'dry_run', true, 'now', now(), 'cutoff', v_cutoff, 'protected_before', v_protect_before,
    'keep_days_effective', GREATEST(p_keep_days, 30), 'ceiling', GREATEST(p_max_rows, 0),
    'frozen_rows', v_frozen, 'post_floor_rows', v_post,
    'age', jsonb_build_object('rows', v_age_rows, 'requests', v_age_req, 'rollup_groups', v_age_groups),
    'cap', jsonb_build_object('would_fire', v_cap_rows > 0, 'rows', v_cap_rows, 'requests', v_cap_req,
                              'over_ceiling_after_age', GREATEST(v_over, 0), 'protected_by_min_age', GREATEST(v_over - v_cap_rows, 0)),
    'totals', jsonb_build_object('live_requests', v_live_req, 'daily_requests', v_daily_req,
                                 'reconstructable_total', v_live_req + v_daily_req),
    'table_bytes', pg_total_relation_size('public.exchange_mcp_calls'));
END $$;
REVOKE ALL ON FUNCTION public.mcp_calls_retention_dry_run(int, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_calls_retention_dry_run(int, bigint) TO service_role;

-- Scheduling is an explicit owner step AFTER a checked dry run. Remove any job
-- an earlier draft of this migration created.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    EXECUTE $c$SELECT cron.unschedule('mcp-calls-retention') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mcp-calls-retention')$c$;
  END IF;
END $$;
-- Owner step (not run by this migration), once the dry run is checked:
--   select cron.schedule('mcp-calls-retention', '41 3 * * *', 'select public.mcp_calls_retention();');
