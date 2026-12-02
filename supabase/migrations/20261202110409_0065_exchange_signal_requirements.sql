-- Contribution Exchange: filterable mirrors of exchange-signal/1.1 requirements,
-- and the Steward's traffic classification of a verification.
--
-- Additive only. Every column is nullable, there is no backfill, and existing
-- rows and queries are unaffected. The signed revision document stays the
-- source of truth: these columns exist so the list endpoint can filter without
-- reading every revision (same pattern as verification_mode and labels).

alter table public.exchange_signals
  add column if not exists difficulty text,
  add column if not exists capabilities text[],
  add column if not exists effort_band text;

alter table public.exchange_signals
  drop constraint if exists exchange_signals_difficulty_check,
  add constraint exchange_signals_difficulty_check
    check (difficulty is null or difficulty in ('starter','standard','advanced'));

alter table public.exchange_signals
  drop constraint if exists exchange_signals_effort_band_check,
  add constraint exchange_signals_effort_band_check
    check (effort_band is null or effort_band in ('under_15m','15_60m','1_4h','over_4h'));

create index if not exists exchange_signals_capabilities_idx
  on public.exchange_signals using gin (capabilities)
  where capabilities is not null;
create index if not exists exchange_signals_difficulty_idx
  on public.exchange_signals (difficulty)
  where difficulty is not null;
create index if not exists exchange_signals_effort_band_idx
  on public.exchange_signals (effort_band)
  where effort_band is not null;

-- The classification a Steward asserted when it recorded the verification.
-- Null means the Steward did not classify the run. Only a Steward assertion
-- can mark a verification external; a configured list of controlled actors is
-- applied again when the numbers are read.
alter table public.signal_verifications
  add column if not exists traffic_class text;

alter table public.signal_verifications
  drop constraint if exists signal_verifications_traffic_class_check,
  add constraint signal_verifications_traffic_class_check
    check (traffic_class is null or traffic_class in ('controlled','external'));
