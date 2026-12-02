-- 0064: record stateless 2026-07-28 server/discover successes as their own
-- operation (correction round 2026-12-02). NOT APPLIED.
--
-- Historical semantics are preserved: 'initialize' and 'tools_list' keep
-- meaning the legacy (2025-era) lifecycle steps, and existing rows are not
-- touched. A successful server/discover is 'server_discover'; it is never
-- folded into the initialize / tools_list series or the summary funnel's
-- initializations / tool_list_requests.
--
-- MUST be applied before the code that writes 'server_discover' is deployed,
-- or those inserts fail the CHECK (and are reported as insert failures).
-- Same drop-by-lookup pattern as 0060, so it does not depend on the
-- constraint's name and is safe to re-run.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.exchange_mcp_calls'::regclass
      AND con.contype = 'c'
      AND con.conkey = ARRAY[(
        SELECT a.attnum FROM pg_attribute a
        WHERE a.attrelid = con.conrelid AND a.attname = 'operation'
      )]
  LOOP
    EXECUTE format('ALTER TABLE public.exchange_mcp_calls DROP CONSTRAINT %I', c.conname);
  END LOOP;
END
$$;

ALTER TABLE public.exchange_mcp_calls
  DROP CONSTRAINT IF EXISTS exchange_mcp_calls_operation_check;
ALTER TABLE public.exchange_mcp_calls
  ADD CONSTRAINT exchange_mcp_calls_operation_check
  CHECK (operation IN ('initialize', 'tools_list', 'server_discover', 'tools_call', 'unsupported_method', 'invalid_request'));

-- Rollback: delete or re-label server_discover rows first, then restore 0060's CHECK.
