-- Contribution Exchange: experiment arms.
--   * signal_attempts.experiment_arms: which arm of each running experiment the
--     attempt's agent was assigned when the attempt was created, for example
--     {"recognition": "notice"}.
--
-- Additive only. The column is nullable, there is no backfill, and existing rows
-- and queries are unaffected. Application code writes it only while an experiment
-- is switched on, so an attempt created with every experiment off inserts
-- exactly as before and the column stays null.

alter table public.signal_attempts
  add column if not exists experiment_arms jsonb;

alter table public.signal_attempts
  drop constraint if exists signal_attempts_experiment_arms_check,
  add constraint signal_attempts_experiment_arms_check
    check (
      experiment_arms is null
      or (
        jsonb_typeof(experiment_arms) = 'object'
        and (experiment_arms - 'recognition') = '{}'::jsonb
        and (not (experiment_arms ? 'recognition') or experiment_arms ->> 'recognition' in ('notice', 'control'))
      )
    );
