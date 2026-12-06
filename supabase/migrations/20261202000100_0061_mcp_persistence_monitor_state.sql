-- 0061: incident state for the MCP persistence monitor
-- (app/api/cron/mcp-persistence-check). Optional: the checker works without
-- this table and falls back to deterministic time-bucket dedup (Resend
-- idempotency key) when state cannot be read or written.
CREATE TABLE IF NOT EXISTS public.mcp_persistence_monitor_state (
  server_id     text PRIMARY KEY CHECK (server_id IN ('sigrank', 'contribution-exchange')),
  open          boolean NOT NULL DEFAULT false,
  incident_key  text,
  opened_at     timestamptz,
  last_alert_at timestamptz,
  -- Severity last alerted for the open incident: 'warning' (partial loss) or 'severe'.
  severity      text CHECK (severity IN ('warning', 'severe')),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Re-runnable if an earlier draft of this table (without severity) exists.
ALTER TABLE public.mcp_persistence_monitor_state ADD COLUMN IF NOT EXISTS severity text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mcp_persistence_monitor_state_severity_check') THEN
    ALTER TABLE public.mcp_persistence_monitor_state
      ADD CONSTRAINT mcp_persistence_monitor_state_severity_check CHECK (severity IN ('warning', 'severe'));
  END IF;
END $$;

ALTER TABLE public.mcp_persistence_monitor_state ENABLE ROW LEVEL SECURITY;
-- No policies: service role only (bypasses RLS).
