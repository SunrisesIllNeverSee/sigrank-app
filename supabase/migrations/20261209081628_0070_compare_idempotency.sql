-- 0070_compare_idempotency.sql
-- Idempotency-Key support for POST /api/v1/stats/compare-bump.
--
-- A keyed request bumps site_counters 'comparisons_ran' at most once per key for
-- 24 hours. Only SHA-256 hex digests of the key and of the raw request body are
-- stored. Keyed requests fail 503 in the app until this function exists; unkeyed
-- requests are unaffected. Additive: one table and one function.
--
-- Returns 'created' | 'replayed' | 'conflict'. service_role only.
--
-- APPLY VIA the Supabase MCP apply_migration (name 0070_compare_idempotency) or
-- the dashboard SQL editor. NEVER `supabase db push` (ledger mismatch).
create table public.compare_idempotency (
  key_hash text primary key check (key_hash ~ '^[0-9a-f]{64}$'),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null
);
create index compare_idempotency_expiry on public.compare_idempotency (expires_at);
alter table public.compare_idempotency enable row level security;
revoke all on public.compare_idempotency from public, anon, authenticated;
grant select, insert, update, delete on public.compare_idempotency to service_role;

create function public.increment_compare_idempotently(p_key_hash text, p_request_hash text)
returns text language plpgsql security invoker set search_path = public as $$
declare previous public.compare_idempotency%rowtype;
begin
  if p_key_hash is null or p_request_hash is null or
    p_key_hash !~ '^[0-9a-f]{64}$' or p_request_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid request identity';
  end if;
  -- Bounded opportunistic purge of expired rows (uses compare_idempotency_expiry);
  -- no external cleanup job is needed.
  delete from public.compare_idempotency where ctid in (
    select ctid from public.compare_idempotency where expires_at < clock_timestamp() limit 50);
  -- Serialize same-key claims including expiry/reclaim. Hash collisions only
  -- serialize unrelated keys; the full key is still used for identity.
  perform pg_advisory_xact_lock(hashtextextended('compare-bump:' || p_key_hash, 0));
  select * into previous from public.compare_idempotency where key_hash = p_key_hash;
  if found and previous.expires_at > clock_timestamp() then
    if previous.request_hash <> p_request_hash then return 'conflict'; end if;
    return 'replayed';
  end if;
  update public.site_counters set value = value + 1, updated_at = clock_timestamp()
    where key = 'comparisons_ran';
  if not found then raise exception 'Comparison counter unavailable'; end if;
  insert into public.compare_idempotency (key_hash, request_hash, expires_at)
    values (p_key_hash, p_request_hash, clock_timestamp() + interval '24 hours')
    on conflict (key_hash) do update set request_hash = excluded.request_hash, expires_at = excluded.expires_at;
  return 'created';
end;
$$;
revoke execute on function public.increment_compare_idempotently(text,text) from public, anon, authenticated;
grant execute on function public.increment_compare_idempotently(text,text) to service_role;
-- Expired rows are purged (up to 50 per call) by the function itself; expiry
-- correctness does not depend on deletion.
