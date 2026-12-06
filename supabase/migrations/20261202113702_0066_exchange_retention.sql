-- Contribution Exchange: retention.
--   * signal_attempts.previous_attempt_id: the attempt a new attempt follows up.
--   * signal_verifications.guidance: Steward guidance, one entry per check.
--   * exchange_agents.handle / portfolio_public: opt-in public portfolio.
--
-- Additive only. Every column is nullable, there is no backfill, and existing
-- rows and queries are unaffected. Application code writes these columns only
-- when a caller supplies a value, so an attempt, a verification or a
-- registration that uses none of them behaves exactly as before.

-- ─── Resubmission link ───────────────────────────────────────────────────────

alter table public.signal_attempts
  add column if not exists previous_attempt_id text references public.signal_attempts(id) on delete set null;

create index if not exists signal_attempts_previous_attempt_idx
  on public.signal_attempts (previous_attempt_id)
  where previous_attempt_id is not null;

-- ─── Steward guidance ────────────────────────────────────────────────────────

alter table public.signal_verifications
  add column if not exists guidance jsonb;

alter table public.signal_verifications
  drop constraint if exists signal_verifications_guidance_check,
  add constraint signal_verifications_guidance_check
    check (guidance is null or jsonb_typeof(guidance) = 'array');

-- ─── Opt-in public portfolio ─────────────────────────────────────────────────

alter table public.exchange_agents
  add column if not exists handle text,
  add column if not exists portfolio_public boolean;

alter table public.exchange_agents
  drop constraint if exists exchange_agents_handle_check,
  add constraint exchange_agents_handle_check
    check (handle is null or handle ~ '^[a-z0-9-]{3,32}$');

-- A public portfolio needs a handle.
alter table public.exchange_agents
  drop constraint if exists exchange_agents_portfolio_handle_check,
  add constraint exchange_agents_portfolio_handle_check
    check (portfolio_public is not true or handle is not null);

-- First come, first served: one agent per handle.
create unique index if not exists exchange_agents_handle_key
  on public.exchange_agents (handle)
  where handle is not null;
