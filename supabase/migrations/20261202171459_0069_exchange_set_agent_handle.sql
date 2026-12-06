-- Contribution Exchange: set a contributor's handle and visibility in one transaction.
--
-- Changing a handle used to be several separate calls (check the handle is free,
-- check nobody holds it, update the agent, then record the hold on the old
-- handle). Two requests could pass the checks together, and a hold could be
-- written after another agent had already taken the handle. This function does
-- all of it inside one transaction, serialised per handle with advisory locks:
--
--   * the agent's own row is locked first, so two requests for one agent queue up;
--   * the old and new handle are then locked in a fixed order, so two agents
--     swapping handles cannot deadlock;
--   * another agent owning the new handle, or holding it within p_hold_days,
--     gives 'handle_unavailable' (one answer, so a private handle is never revealed);
--   * on a handle change the old handle is held for this agent, any hold on the
--     new handle is cleared, and expired holds are pruned.
--
-- Returns jsonb: { status, handle, portfolio_public } where status is one of
-- ok, handle_unavailable, unlist_first, handle_required, not_found.
--
-- Additive and idempotent (create or replace). The application falls back to
-- the previous separate calls when this function does not exist yet, so it can
-- be deployed before or after this migration.

create or replace function public.exchange_set_agent_visibility(
  p_agent_id uuid,
  p_handle text,
  p_public boolean,
  p_hold_days int default 30
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_old text;
  v_was_public boolean;
  v_new text;
  v_changed boolean;
  v_hold_since timestamptz := now() - make_interval(days => coalesce(p_hold_days, 30));
begin
  -- Lock the agent row: requests for the same agent run one after another.
  select handle, portfolio_public is true
    into v_old, v_was_public
    from public.exchange_agents
   where id = p_agent_id
     for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  -- A null handle leaves the current one in place.
  v_new := coalesce(p_handle, v_old);
  v_changed := v_new is distinct from v_old;

  if v_changed and v_was_public then
    return jsonb_build_object('status', 'unlist_first', 'handle', v_old, 'portfolio_public', v_was_public);
  end if;
  if p_public and v_new is null then
    return jsonb_build_object('status', 'handle_required', 'handle', v_old, 'portfolio_public', v_was_public);
  end if;

  if v_changed then
    -- Lock the handles involved in a fixed (sorted) order.
    perform pg_advisory_xact_lock(k)
       from (
         select distinct hashtext('exchange_handle:' || h)::bigint as k
           from unnest(array[v_old, v_new]) as h
          where h is not null
          order by 1
       ) keys;

    if exists (select 1 from public.exchange_agents where handle = v_new and id <> p_agent_id) then
      return jsonb_build_object('status', 'handle_unavailable');
    end if;
    if exists (
      select 1 from public.exchange_released_handles
       where handle = v_new and released_by is distinct from p_agent_id and released_at > v_hold_since
    ) then
      return jsonb_build_object('status', 'handle_unavailable');
    end if;
  end if;

  begin
    update public.exchange_agents
       set handle = v_new, portfolio_public = p_public, updated_at = now()
     where id = p_agent_id;
  exception when unique_violation then
    return jsonb_build_object('status', 'handle_unavailable');
  end;

  if v_changed then
    delete from public.exchange_released_handles where handle = v_new;
    if v_old is not null then
      insert into public.exchange_released_handles (handle, released_by, released_at)
      values (v_old, p_agent_id, now())
      on conflict (handle) do update set released_by = excluded.released_by, released_at = excluded.released_at;
    end if;
    -- Skip rows another transaction has locked: they are not ours to wait for.
    delete from public.exchange_released_handles
     where handle in (
       select handle from public.exchange_released_handles
        where released_at <= v_hold_since
          for update skip locked
     );
  end if;

  return jsonb_build_object('status', 'ok', 'handle', v_new, 'portfolio_public', p_public);
end;
$$;

revoke all on function public.exchange_set_agent_visibility(uuid, text, boolean, int) from public, anon, authenticated;
grant execute on function public.exchange_set_agent_visibility(uuid, text, boolean, int) to service_role;
