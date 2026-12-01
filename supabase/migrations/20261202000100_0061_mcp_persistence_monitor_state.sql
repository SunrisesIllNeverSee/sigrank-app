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
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mcp_persistence_monitor_state ENABLE ROW LEVEL SECURITY;
-- No policies: service role only (bypasses RLS).
