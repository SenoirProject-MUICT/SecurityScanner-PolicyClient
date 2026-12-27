-- Auth owns session lifetime. Never backfill from the gateway's user agent.
create schema if not exists private;
create table if not exists private.device_sessions (
  session_id uuid primary key references auth.sessions(id) on delete cascade,
  user_id uuid not null,
  device_label text check (char_length(device_label) between 1 and 64),
  last_active_at timestamptz not null
);
alter table private.device_sessions enable row level security;
revoke all on private.device_sessions from public, anon, authenticated, service_role;

-- One indexed join on the request path. Avoid even taking an update lock
-- on recent rows. The conflict predicate handles concurrent first requests.
create or replace function public.check_device_session(
  p_user uuid, p_current uuid, p_label text, p_touch boolean
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  last_seen timestamptz;
begin
  select d.last_active_at into last_seen
  from auth.sessions s left join private.device_sessions d
    on d.session_id = s.id and d.user_id = s.user_id
  where s.id = p_current and s.user_id = p_user
    and (s.not_after is null or s.not_after > now());
  if not found then return false; end if;

  if p_touch and (last_seen is null or last_seen <= now() - interval '5 minutes') then
    begin
      insert into private.device_sessions as d (session_id, user_id, device_label, last_active_at)
      values (p_current, p_user, p_label, now())
      on conflict (session_id) do update set last_active_at = excluded.last_active_at
      where d.user_id = excluded.user_id
        and d.last_active_at <= excluded.last_active_at - interval '5 minutes';
    exception when foreign_key_violation then
      -- A concurrent sign-out removed the parent before the first touch.
      return false;
    end;
  end if;
  return true;
end;
$$;

create or replace function public.list_device_sessions(
  p_user uuid, p_current uuid, p_after timestamptz, p_after_id uuid, p_limit integer
) returns table (
  id uuid, device_label text, created_at timestamptz, last_active_at timestamptz, activity_basis text
) language sql stable security definer set search_path = '' as $$
  with devices as (
    select s.id, coalesce(d.device_label, 'Unknown device') as label, s.created_at,
           coalesce(d.last_active_at, s.refreshed_at at time zone 'UTC', s.created_at) as active,
           case when d.last_active_at is not null then 'request'
                when s.refreshed_at is not null then 'refresh' else 'signIn' end as basis
    from auth.sessions s left join private.device_sessions d
      on d.session_id = s.id and d.user_id = s.user_id
    where s.user_id = p_user and (s.not_after is null or s.not_after > now())
  )
  select d.id, d.label, d.created_at, d.active, d.basis
  from devices d
  where exists (select 1 from devices where id = p_current)
    and (p_after_id is null or (d.id <> p_current and
         (p_after_id = p_current or (d.active, d.id) < (p_after, p_after_id))))
  order by (d.id = p_current) desc, d.active desc, d.id desc
  limit least(p_limit, 101);
$$;

-- A null target means all other devices. Check the caller again in this
-- transaction, including when the earlier request check raced a revocation.
create or replace function public.revoke_device_sessions(
  p_user uuid, p_current uuid, p_target uuid
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  revoked integer;
begin
  -- Concurrent requests must acquire the caller and target rows in the same order.
  perform id from auth.sessions
  where user_id = p_user and (p_target is null or id in (p_current, p_target))
  order by id for update;
  if not exists (
    select 1 from auth.sessions where id = p_current and user_id = p_user
      and (not_after is null or not_after > clock_timestamp())
  ) then return null; end if;
  delete from auth.sessions
  where user_id = p_user and id <> p_current and (p_target is null or id = p_target);
  get diagnostics revoked = row_count;
  return revoked;
end;
$$;

revoke all on function public.check_device_session(uuid, uuid, text, boolean),
  public.list_device_sessions(uuid, uuid, timestamptz, uuid, integer),
  public.revoke_device_sessions(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.check_device_session(uuid, uuid, text, boolean),
  public.list_device_sessions(uuid, uuid, timestamptz, uuid, integer),
  public.revoke_device_sessions(uuid, uuid, uuid) to service_role;
