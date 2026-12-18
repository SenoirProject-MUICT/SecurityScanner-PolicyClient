create table public.feature_flags (
  key text primary key check (key ~ '^[a-z][a-zA-Z0-9]{1,40}$'),
  enabled boolean not null,
  updated_by uuid references auth.users on delete set null,
  updated_at timestamptz not null default now()
);

create table public.platform_maintenance (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  message text not null default 'Zentra is down for planned maintenance. Your policies and reviews are safe.'
          check (char_length(message) between 1 and 280),
  back_at timestamptz,
  note text check (char_length(note) <= 280),
  started_at timestamptz,
  started_by uuid references auth.users on delete set null,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
insert into public.platform_maintenance default values;

alter table public.feature_flags enable row level security;
alter table public.platform_maintenance enable row level security;

revoke all on public.feature_flags, public.platform_maintenance
from public, anon, authenticated;
grant select, insert, update on public.feature_flags to service_role;
grant select, update on public.platform_maintenance to service_role;

create function public.set_platform_feature_flag(
  p_actor uuid, p_name text, p_key text, p_enabled boolean, p_default boolean, p_note text default null
) returns jsonb language plpgsql set search_path = '' as $$
declare
  previous_enabled boolean;
  changed public.feature_flags%rowtype;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return '{"result":"forbidden"}'; end if;

  select enabled into previous_enabled from public.feature_flags where key = p_key for update;
  if not found then
    previous_enabled := p_default;
  end if;

  insert into public.feature_flags (key, enabled, updated_by, updated_at)
  values (p_key, p_enabled, p_actor, now())
  on conflict (key) do update
    set enabled = excluded.enabled,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
  returning * into changed;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, before, after, note)
  values (
    p_actor,
    left(p_name, 120),
    'flags',
    case when p_enabled then 'flag.enabled' else 'flag.disabled' end,
    jsonb_build_object('key', p_key, 'enabled', previous_enabled),
    jsonb_build_object('key', p_key, 'enabled', changed.enabled),
    p_note
  );

  return jsonb_build_object(
    'key', changed.key,
    'enabled', changed.enabled,
    'updatedAt', changed.updated_at
  );
end;
$$;

create function public.set_platform_maintenance(
  p_actor uuid,
  p_name text,
  p_enabled boolean,
  p_message text,
  p_back_at timestamptz,
  p_note text,
  p_version integer
) returns jsonb language plpgsql set search_path = '' as $$
declare
  previous public.platform_maintenance%rowtype;
  changed public.platform_maintenance%rowtype;
  next_started_at timestamptz;
  next_started_by uuid;
  audit_action text;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return '{"result":"forbidden"}'; end if;

  select * into previous from public.platform_maintenance where singleton for update;
  if previous.version <> p_version then return '{"result":"conflict"}'; end if;

  if not previous.enabled and p_enabled then
    next_started_at := now();
    next_started_by := p_actor;
    audit_action := 'maintenance.enabled';
  elsif previous.enabled and not p_enabled then
    next_started_at := null;
    next_started_by := null;
    audit_action := 'maintenance.disabled';
  else
    next_started_at := previous.started_at;
    next_started_by := previous.started_by;
    audit_action := 'maintenance.updated';
  end if;

  update public.platform_maintenance set
    enabled = p_enabled,
    message = p_message,
    back_at = p_back_at,
    note = p_note,
    started_at = next_started_at,
    started_by = next_started_by,
    version = previous.version + 1,
    updated_at = now()
  where singleton
  returning * into changed;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, before, after, note)
  values (
    p_actor,
    left(p_name, 120),
    'maintenance',
    audit_action,
    jsonb_build_object('enabled', previous.enabled, 'message', previous.message, 'backAt', previous.back_at),
    jsonb_build_object('enabled', changed.enabled, 'message', changed.message, 'backAt', changed.back_at),
    p_note
  );

  return jsonb_build_object(
    'enabled', changed.enabled,
    'message', changed.message,
    'backAt', changed.back_at,
    'note', changed.note,
    'startedAt', changed.started_at,
    'version', changed.version
  );
end;
$$;

revoke execute on function
  public.set_platform_feature_flag(uuid, text, text, boolean, boolean, text),
  public.set_platform_maintenance(uuid, text, boolean, text, timestamptz, text, integer)
from public, anon, authenticated;

grant execute on function
  public.set_platform_feature_flag(uuid, text, text, boolean, boolean, text),
  public.set_platform_maintenance(uuid, text, boolean, text, timestamptz, text, integer)
to service_role;
