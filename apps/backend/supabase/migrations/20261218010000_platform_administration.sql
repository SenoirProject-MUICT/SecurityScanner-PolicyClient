create table public.platform_audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_id uuid references auth.users on delete set null,
  actor_name text not null check (char_length(actor_name) <= 120),
  area text not null check (area in ('update', 'github', 'limits', 'flags', 'maintenance', 'owner')),
  action text not null check (char_length(action) <= 64),
  before jsonb,
  after jsonb,
  note text check (char_length(note) <= 280)
);
create index platform_audit_area_at_idx on public.platform_audit_log (area, at desc, id desc);

create function public.prevent_platform_audit_changes() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 then
    -- Let the foreign key clear its reference when the account is deleted.
    if old.actor_id is not null and new.actor_id is null
      and to_jsonb(new) - 'actor_id' = to_jsonb(old) - 'actor_id' then
      return new;
    end if;
  end if;
  raise exception 'Platform audit log is append-only';
end;
$$;
create trigger platform_audit_prevent_update
before update on public.platform_audit_log
for each row execute function public.prevent_platform_audit_changes();
create trigger platform_audit_prevent_removal
before delete or truncate on public.platform_audit_log
for each statement execute function public.prevent_platform_audit_changes();

create table public.platform_settings (
  key text primary key check (key = 'rate_limits'),
  value jsonb not null,
  version integer not null default 1,
  updated_by uuid references auth.users on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.platform_settings (key, value) values ('rate_limits', '{}');

create table public.platform_owner_transfers (
  id uuid primary key default gen_random_uuid(),
  from_user uuid not null references auth.users on delete cascade,
  to_user uuid not null references auth.users on delete cascade check (to_user <> from_user),
  to_email text not null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled', 'expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  decided_at timestamptz
);
create unique index platform_owner_transfers_one_pending
on public.platform_owner_transfers ((true)) where status = 'pending';

alter table public.platform_audit_log enable row level security;
alter table public.platform_settings enable row level security;
alter table public.platform_owner_transfers enable row level security;
revoke all on public.platform_audit_log, public.platform_settings, public.platform_owner_transfers
from public, anon, authenticated;
revoke all on public.platform_audit_log from service_role;
grant select, insert on public.platform_audit_log to service_role;
grant select, update on public.platform_settings to service_role;
grant select, insert, update on public.platform_owner_transfers to service_role;

create function public.platform_account_name(p_user uuid) returns text
language sql set search_path = '' as $$
  select left(coalesce(nullif(raw_user_meta_data->>'full_name', ''),
                       nullif(raw_user_meta_data->>'name', ''),
                       nullif(split_part(email, '@', 1), ''), 'Platform account'), 120)
  from auth.users where id = p_user;
$$;

create function public.change_platform_rate_limits(
  p_actor uuid, p_name text, p_values jsonb, p_version integer, p_note text, p_reset boolean
) returns jsonb language plpgsql set search_path = '' as $$
declare
  previous public.platform_settings%rowtype;
  changed public.platform_settings%rowtype;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return '{"result":"forbidden"}'; end if;
  select * into previous from public.platform_settings where key = 'rate_limits' for update;
  if not p_reset and previous.version <> p_version then return '{"result":"conflict"}'; end if;
  update public.platform_settings set
    value = case when p_reset then '{}'::jsonb else previous.value || p_values end,
    version = previous.version + 1, updated_by = p_actor, updated_at = now()
  where key = 'rate_limits' returning * into changed;
  insert into public.platform_audit_log (actor_id, actor_name, area, action, before, after, note)
  values (p_actor, left(p_name, 120), 'limits', case when p_reset then 'limits.reset' else 'limits.changed' end,
          previous.value, changed.value, p_note);
  return jsonb_build_object('value', changed.value, 'version', changed.version);
end;
$$;

-- Lock the singleton first for all reads and writes that can resolve a transfer, including reset.
create function public.platform_owner_transfer(
  p_actor uuid, p_action text, p_transfer uuid default null, p_email text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  setup public.platform_setup%rowtype;
  offer public.platform_owner_transfers%rowtype;
  recipient auth.users%rowtype;
  result text;
begin
  select * into setup from public.platform_setup where singleton for update;
  if p_action in ('owner', 'create', 'cancel') and setup.owner_id is distinct from p_actor then
    return '{"result":"forbidden"}';
  end if;
  select * into offer from public.platform_owner_transfers where status = 'pending' for update;
  if offer.id is not null and offer.expires_at <= clock_timestamp() then
    update public.platform_owner_transfers set status = 'expired', decided_at = clock_timestamp()
    where id = offer.id;
    insert into public.platform_audit_log (actor_name, area, action, after)
    values ('System', 'owner', 'owner.expired', jsonb_build_object('transferId', offer.id));
    offer := null;
  end if;

  if p_action = 'owner' then
    return jsonb_build_object(
      'owner', jsonb_build_object('name', public.platform_account_name(setup.owner_id), 'since', setup.claimed_at),
      'pendingTransfer', case when offer.id is not null then jsonb_build_object(
        'id', offer.id, 'toEmail', offer.to_email, 'createdAt', offer.created_at, 'expiresAt', offer.expires_at
      ) end
    );
  elsif p_action = 'offer' then
    if offer.to_user = p_actor and offer.from_user = setup.owner_id then
      return jsonb_build_object('id', offer.id, 'fromName', public.platform_account_name(offer.from_user),
                                'expiresAt', offer.expires_at);
    end if;
    return null;
  elsif p_action = 'create' then
    if offer.id is not null then return '{"result":"conflict"}'; end if;
    select users.* into recipient from auth.users as users
      where lower(users.email) = lower(p_email)
        and coalesce((to_jsonb(users)->>'is_sso_user')::boolean, false) is false
        and to_jsonb(users)->>'deleted_at' is null
      limit 1;
    if not found then return '{"result":"unknown_email"}'; end if;
    if recipient.id = p_actor then return '{"result":"own_email"}'; end if;
    insert into public.platform_owner_transfers (from_user, to_user, to_email)
    values (p_actor, recipient.id, recipient.email) returning * into offer;
    result := 'requested';
  elsif p_action in ('cancel', 'accept', 'decline') then
    select * into offer from public.platform_owner_transfers where id = p_transfer for update;
    if not found or (p_action = 'cancel' and offer.from_user <> p_actor)
      or (p_action <> 'cancel' and offer.to_user <> p_actor) then
      return '{"result":"missing"}';
    end if;
    if offer.status <> 'pending' or offer.from_user is distinct from setup.owner_id then
      if p_action <> 'cancel' and (offer.status = 'expired' or offer.from_user is distinct from setup.owner_id)
        and offer.status <> 'accepted' then return '{"result":"gone"}'; end if;
      return '{"result":"missing"}';
    end if;
    result := case p_action when 'cancel' then 'cancelled' when 'accept' then 'accepted' else 'declined' end;
    update public.platform_owner_transfers set status = result, decided_at = clock_timestamp() where id = offer.id;
    if result = 'accepted' then
      update public.platform_setup set owner_id = p_actor, claimed_at = now(), updated_at = now() where singleton;
    end if;
  else
    raise exception 'Unknown transfer action';
  end if;
  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  values (p_actor, public.platform_account_name(p_actor), 'owner', 'owner.' || result,
          jsonb_build_object('transferId', offer.id));
  return jsonb_build_object('id', offer.id, 'toEmail', offer.to_email, 'expiresAt', offer.expires_at);
end;
$$;

create function public.cancel_transfer_on_owner_change() returns trigger
language plpgsql set search_path = '' as $$
declare
  cancelled uuid;
begin
  update public.platform_owner_transfers
    set status = case when expires_at <= clock_timestamp() then 'expired' else 'cancelled' end,
        decided_at = clock_timestamp()
    where status = 'pending' and from_user = old.owner_id
    returning id into cancelled;
  if cancelled is not null then
    insert into public.platform_audit_log (actor_name, area, action, after)
    select 'System', 'owner', 'owner.' || status, jsonb_build_object('transferId', id)
    from public.platform_owner_transfers where id = cancelled;
  end if;
  return new;
end;
$$;
create trigger platform_owner_change_cancels_transfer
after update of owner_id on public.platform_setup
for each row when (old.owner_id is distinct from new.owner_id)
execute function public.cancel_transfer_on_owner_change();

revoke execute on function public.prevent_platform_audit_changes(), public.cancel_transfer_on_owner_change(),
  public.platform_account_name(uuid), public.change_platform_rate_limits(uuid, text, jsonb, integer, text, boolean),
  public.platform_owner_transfer(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.change_platform_rate_limits(uuid, text, jsonb, integer, text, boolean),
  public.platform_owner_transfer(uuid, text, uuid, text) to service_role;

create function public.save_platform_github_app(p_actor uuid, p_expected_app bigint, p_values jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  current_app bigint;
  replacement public.github_app_credentials%rowtype;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return false; end if;
  lock table public.github_app_credentials in share row exclusive mode;
  select app_id into current_app from public.github_app_credentials where singleton;
  if current_app is distinct from p_expected_app then return false; end if;
  select * into replacement from jsonb_populate_record(
    null::public.github_app_credentials, p_values || '{"singleton":true}'
  );
  delete from public.github_app_credentials where singleton;
  insert into public.github_app_credentials select replacement.*;
  insert into public.platform_audit_log (actor_id, actor_name, area, action)
  values (p_actor, public.platform_account_name(p_actor), 'github',
          case when current_app is null then 'github.connected' else 'github.replaced' end);
  return true;
end;
$$;

create function public.record_platform_update(p_actor uuid, p_action text, p_version text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return false; end if;
  if p_action not in ('update.checked', 'update.requested') then raise exception 'Invalid action'; end if;
  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  values (p_actor, public.platform_account_name(p_actor), 'update', p_action,
          case when p_version is not null then jsonb_build_object('version', p_version) end);
  return true;
end;
$$;

create function public.platform_github_sync_health() returns jsonb
language sql stable set search_path = '' as $$
  with sync as (
    select sync_status, last_synced_at, updated_at,
      case
        when sync_error ~* '(rate limit|429)' then 'rate_limited'
        when sync_error ~* '(not found|404)' then 'not_found'
        when sync_error ~* '(permission|forbidden|access denied|403|401)' then 'lost_permission'
        else 'other'
      end as kind
    from public.repositories where provider = 'github' and is_linked
  ), problems as (
    select kind, count(*) as count, min(updated_at) as since
    from sync where sync_status = 'failed' group by kind
  )
  select jsonb_build_object(
    'lastSuccessAt', max(last_synced_at),
    'lastAttemptAt', max(updated_at) filter (where sync_status <> 'idle'),
    'total', count(*),
    'healthy', count(*) filter (where sync_status = 'succeeded'),
    'failing', count(*) filter (where sync_status = 'failed'),
    'problems', coalesce((select jsonb_agg(to_jsonb(problems) order by kind) from problems), '[]'::jsonb)
  ) from sync;
$$;
revoke execute on function public.save_platform_github_app(uuid, bigint, jsonb),
  public.record_platform_update(uuid, text, text), public.platform_github_sync_health()
  from public, anon, authenticated;
grant execute on function public.save_platform_github_app(uuid, bigint, jsonb),
  public.record_platform_update(uuid, text, text), public.platform_github_sync_health()
  to service_role;
