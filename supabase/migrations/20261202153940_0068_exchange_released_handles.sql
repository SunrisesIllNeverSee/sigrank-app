-- Contribution Exchange: released contributor handles.
--
-- When an agent changes its handle, the old one is recorded here so a different
-- agent cannot take it straight away and have old links show someone else. The
-- application holds a released handle for the agent that released it for 30 days.
--
-- Additive only: one new table, no change to existing tables. Application code
-- treats a missing table as "no holds", so it is safe to deploy before or after.

create table if not exists public.exchange_released_handles (
  handle text primary key check (handle ~ '^[a-z0-9-]{3,32}$'),
  released_by uuid not null references public.exchange_agents(id) on delete cascade,
  released_at timestamptz not null default now()
);

-- Service-role only, like the other exchange tables: no policies are defined.
alter table public.exchange_released_handles enable row level security;
