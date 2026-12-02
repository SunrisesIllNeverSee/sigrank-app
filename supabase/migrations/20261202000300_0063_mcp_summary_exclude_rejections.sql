-- 0063: mcp_observability_summary excludes pre-handler rejection rows. NOT APPLIED.
--
-- Rejection rows (metadata.rejection = true; origin 403 / rate limit 429 /
-- malformed body) were counted as calls, inflating total_calls, by_operation
-- ('invalid_request'), by_result and by_server (incl. 'analyst'). They are now
-- excluded from all totals and reported on their own as
-- rejections = {rows, requests}, where aggregate rows (metadata.aggregate) count
-- as suppressed_count requests. Same signature as 0043; CREATE OR REPLACE only,
-- no data is changed. Safe to re-run.

CREATE OR REPLACE FUNCTION mcp_observability_summary(
  p_since       TIMESTAMPTZ DEFAULT now() - interval '7 days',
  p_domain      TEXT         DEFAULT NULL,
  p_transport   TEXT         DEFAULT NULL,
  p_tool        TEXT         DEFAULT NULL,
  p_result      TEXT         DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH filtered AS (
    SELECT
      server_id, transport, operation, tool_name, target_domain,
      auth_tier, result, duration_ms, idempotent_replay, metadata
    FROM public.exchange_mcp_calls
    WHERE occurred_at >= p_since
      -- Pre-handler rejection rows (origin 403, rate limit, malformed body) are not calls:
      -- they are excluded from every count below and reported separately as "rejections".
      AND COALESCE(metadata->>'rejection', 'false') <> 'true'
      AND (p_domain    IS NULL OR target_domain = p_domain)
      AND (p_transport IS NULL OR transport      = p_transport)
      AND (p_tool      IS NULL OR tool_name      = p_tool)
      AND (p_result    IS NULL OR result         = p_result)
  ),
  rejected AS (
    -- Aggregate rows stand for suppressed_count requests; sum requests, not rows.
    SELECT count(*) AS row_count,
           COALESCE(sum(CASE WHEN COALESCE(metadata->>'suppressed_count', '') ~ '^[0-9]+$'
                             THEN (metadata->>'suppressed_count')::bigint ELSE 1 END), 0) AS request_count
    FROM public.exchange_mcp_calls
    WHERE occurred_at >= p_since AND metadata->>'rejection' = 'true'
      AND (p_domain    IS NULL OR target_domain = p_domain)
      AND (p_transport IS NULL OR transport      = p_transport)
      AND (p_tool      IS NULL OR tool_name      = p_tool)
      AND (p_result    IS NULL OR result         = p_result)
  ),
  totals AS (
    SELECT
      count(*) AS total_calls,
      COALESCE(avg(duration_ms), 0)::int AS avg_duration_ms,
      count(*) FILTER (WHERE idempotent_replay = true) AS idempotent_replays
    FROM filtered
  ),
  by_server AS (
    SELECT COALESCE(jsonb_object_agg(server_id, cnt), '{}'::jsonb) AS agg
    FROM (SELECT server_id, count(*) AS cnt FROM filtered GROUP BY server_id) s
  ),
  by_transport AS (
    SELECT COALESCE(jsonb_object_agg(transport, cnt), '{}'::jsonb) AS agg
    FROM (SELECT transport, count(*) AS cnt FROM filtered GROUP BY transport) s
  ),
  by_operation AS (
    SELECT COALESCE(jsonb_object_agg(operation, cnt), '{}'::jsonb) AS agg
    FROM (SELECT operation, count(*) AS cnt FROM filtered GROUP BY operation) s
  ),
  by_tool AS (
    -- Bounded keys: only known, charset-safe tool names; everything else is one 'unknown_tool' bucket.
    SELECT COALESCE(jsonb_object_agg(k, cnt), '{}'::jsonb) AS agg
    FROM (
      SELECT k, cnt FROM (
        SELECT CASE WHEN metadata->>'mcp_tool_known' = 'true' AND tool_name ~ '^[A-Za-z0-9_.:-]{1,64}$'
                    THEN tool_name ELSE 'unknown_tool' END AS k,
               count(*) AS cnt
        FROM filtered WHERE tool_name IS NOT NULL GROUP BY 1
      ) g ORDER BY cnt DESC LIMIT 50
    ) s
  ),
  by_domain AS (
    -- Bounded keys: valid hostnames only (<= 253 chars), else one 'invalid' bucket; top 50 by count.
    SELECT COALESCE(jsonb_object_agg(k, cnt), '{}'::jsonb) AS agg
    FROM (
      SELECT k, cnt FROM (
        SELECT CASE WHEN length(target_domain) <= 253 AND target_domain ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'
                    THEN target_domain ELSE 'invalid' END AS k,
               count(*) AS cnt
        FROM filtered WHERE target_domain IS NOT NULL GROUP BY 1
      ) g ORDER BY cnt DESC LIMIT 50
    ) s
  ),
  by_result AS (
    SELECT COALESCE(jsonb_object_agg(result, cnt), '{}'::jsonb) AS agg
    FROM (SELECT result, count(*) AS cnt FROM filtered GROUP BY result) s
  ),
  by_auth_tier AS (
    SELECT COALESCE(jsonb_object_agg(auth_tier, cnt), '{}'::jsonb) AS agg
    FROM (SELECT auth_tier, count(*) AS cnt FROM filtered GROUP BY auth_tier) s
  ),
  funnel AS (
    SELECT
      count(*) FILTER (WHERE operation = 'initialize')  AS initializations,
      count(*) FILTER (WHERE operation = 'tools_list')  AS tool_list_requests,
      count(*) FILTER (WHERE operation = 'tools_call')  AS tool_calls,
      count(*) FILTER (WHERE tool_name IN ('exchange_get_signal', 'exchange_list_signals')) AS signals_viewed,
      count(*) FILTER (WHERE tool_name = 'exchange_create_attempt') AS attempts_created,
      count(*) FILTER (WHERE tool_name = 'exchange_submit_attempt') AS submissions_received,
      count(*) FILTER (WHERE tool_name IN ('exchange_propose', 'exchange_create_proposal_from_attempt')) AS proposals_created
    FROM filtered
  )
  SELECT jsonb_build_object(
    'total_calls',        t.total_calls,
    'by_server',          bs.agg,
    'by_transport',       bt.agg,
    'by_operation',       bo.agg,
    'by_tool',            bt2.agg,
    'by_domain',          bd.agg,
    'by_result',          br.agg,
    'by_auth_tier',       bat.agg,
    'avg_duration_ms',    CASE WHEN t.total_calls > 0 THEN t.avg_duration_ms ELSE NULL END,
    'idempotent_replays', t.idempotent_replays,
    'rejections',         jsonb_build_object('rows', rj.row_count, 'requests', rj.request_count),
    'funnel', jsonb_build_object(
      'initializations',     f.initializations,
      'tool_list_requests',  f.tool_list_requests,
      'tool_calls',          f.tool_calls,
      'signals_viewed',      f.signals_viewed,
      'attempts_created',    f.attempts_created,
      'submissions_received', f.submissions_received,
      'proposals_created',   f.proposals_created
    )
  )
  FROM totals t
  CROSS JOIN by_server bs
  CROSS JOIN by_transport bt
  CROSS JOIN by_operation bo
  CROSS JOIN by_tool bt2
  CROSS JOIN by_domain bd
  CROSS JOIN by_result br
  CROSS JOIN by_auth_tier bat
  CROSS JOIN funnel f
  CROSS JOIN rejected rj;
$$;

GRANT EXECUTE ON FUNCTION mcp_observability_summary TO service_role;
