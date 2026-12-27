-- Saved email (SMTP) services, the one in use, and the test each activation needs.
-- Only adds objects. Nothing sends email yet.

create table public.email_services (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('brevo', 'resend', 'ses', 'other')),
  label text not null check (char_length(label) between 1 and 80),
  from_email text not null check (char_length(from_email) between 3 and 254),
  from_name text not null check (char_length(from_name) between 1 and 80),
  region text check (char_length(region) <= 32),
  host text not null check (char_length(host) between 1 and 253),
  port integer not null check (port in (465, 587, 2525)),
  tls_mode text not null check (tls_mode in ('starttls', 'implicit')),
  -- Encrypted by the API; the key is not in the database.
  username_ciphertext text not null,
  credential_ciphertext text not null,
  key_version integer not null default 1,
  revision integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The service in use. "on delete restrict" keeps the one in use from being deleted.
create table public.email_settings (
  singleton boolean primary key default true check (singleton),
  active_service_id uuid references public.email_services on delete restrict,
  generation integer not null default 1,
  updated_by uuid references auth.users on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.email_settings default values;

-- One test send of one revision. The sender sets state 'submitted' and valid_until (10 minutes) when
-- the mail server accepts it; activation reads it in the same transaction that switches services.
create table public.email_service_tests (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references public.email_services on delete cascade,
  revision integer not null,
  generation integer not null,
  requested_by uuid not null references auth.users on delete cascade,
  state text not null default 'queued'
    check (state in ('queued', 'sending', 'submitted', 'failed', 'cancelled')),
  valid_until timestamptz,
  created_at timestamptz not null default now()
);
create index email_service_tests_service_idx on public.email_service_tests (service_id);

alter table public.email_services enable row level security;
alter table public.email_settings enable row level security;
alter table public.email_service_tests enable row level security;
revoke all on public.email_services, public.email_settings, public.email_service_tests
from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.email_services, public.email_service_tests
to service_role;
grant select, update on public.email_settings to service_role;

alter table public.platform_audit_log drop constraint platform_audit_log_area_check;
alter table public.platform_audit_log add constraint platform_audit_log_area_check
  check (area in ('update', 'github', 'limits', 'flags', 'maintenance', 'owner', 'scanner', 'email'));

-- Each change below locks the platform_setup row first, so the owner cannot change under it and the
-- changes run one at a time. The audit entry commits with the change and holds no address or secret.

create function public.save_email_service(
  p_actor uuid, p_name text, p_id uuid, p_revision integer, p_service jsonb
) returns jsonb language plpgsql set search_path = '' as $$
declare
  active uuid;
  previous public.email_services%rowtype;
  wanted public.email_services%rowtype;
  saved public.email_services%rowtype;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return '{"result":"forbidden"}'; end if;
  select active_service_id into active from public.email_settings where singleton for update;
  wanted := jsonb_populate_record(null::public.email_services, p_service);

  if p_id is null then
    if (select count(*) from public.email_services) >= 20 then return '{"result":"limit"}'; end if;
    insert into public.email_services (
      provider, label, from_email, from_name, region, host, port, tls_mode,
      username_ciphertext, credential_ciphertext, key_version
    ) values (
      wanted.provider, wanted.label, wanted.from_email, wanted.from_name, wanted.region,
      wanted.host, wanted.port, wanted.tls_mode,
      wanted.username_ciphertext, wanted.credential_ciphertext, wanted.key_version
    ) returning * into saved;
  else
    select * into previous from public.email_services where id = p_id for update;
    if not found then return '{"result":"missing"}'; end if;
    if previous.id = active then return '{"result":"active"}'; end if;
    if previous.revision is distinct from p_revision then
      return '{"result":"revision_conflict"}';
    end if;
    update public.email_services set
      label = wanted.label,
      from_email = wanted.from_email,
      from_name = wanted.from_name,
      region = wanted.region,
      host = wanted.host,
      port = wanted.port,
      tls_mode = wanted.tls_mode,
      username_ciphertext = wanted.username_ciphertext,
      credential_ciphertext = wanted.credential_ciphertext,
      key_version = wanted.key_version,
      revision = revision + 1,
      updated_at = now()
    where id = p_id
    returning * into saved;
  end if;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  values (
    p_actor, left(p_name, 120), 'email',
    case when p_id is null then 'email.service_created' else 'email.service_updated' end,
    jsonb_build_object(
      'serviceId', saved.id,
      'provider', saved.provider,
      'revision', saved.revision,
      'credentialReplaced',
        p_id is not null and saved.credential_ciphertext <> previous.credential_ciphertext
    )
  );
  return to_jsonb(saved);
end;
$$;

create function public.delete_email_service(p_actor uuid, p_name text, p_id uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  active uuid;
  removed public.email_services%rowtype;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return '{"result":"forbidden"}'; end if;
  select active_service_id into active from public.email_settings where singleton for update;
  if active = p_id then return '{"result":"active"}'; end if;

  delete from public.email_services where id = p_id returning * into removed;
  if found then
    insert into public.platform_audit_log (actor_id, actor_name, area, action, before)
    values (
      p_actor, left(p_name, 120), 'email', 'email.service_deleted',
      jsonb_build_object('serviceId', removed.id, 'provider', removed.provider)
    );
  end if;
  return '{"result":"ok"}';
end;
$$;

-- p_service null turns email off. p_generation is the settings generation the owner was looking at.
create function public.set_active_email_service(
  p_actor uuid, p_name text, p_service uuid, p_test uuid, p_generation integer
) returns jsonb language plpgsql set search_path = '' as $$
declare
  settings public.email_settings%rowtype;
  target public.email_services%rowtype;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return '{"result":"forbidden"}'; end if;
  select * into settings from public.email_settings where singleton for update;
  if settings.generation is distinct from p_generation then
    return '{"result":"generation_conflict"}';
  end if;

  if p_service is not null then
    select * into target from public.email_services where id = p_service for update;
    if not found then return '{"result":"missing"}'; end if;
    perform 1 from public.email_service_tests
    where id = p_test
      and service_id = target.id
      and revision = target.revision
      and generation = settings.generation
      and requested_by = p_actor
      and state = 'submitted'
      and valid_until > now();
    if not found then return '{"result":"test_required"}'; end if;
  end if;

  update public.email_settings
  set active_service_id = p_service,
      generation = generation + 1,
      updated_by = p_actor,
      updated_at = now()
  where singleton;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, before, after)
  values (
    p_actor, left(p_name, 120), 'email',
    case when p_service is null then 'email.turned_off' else 'email.activated' end,
    jsonb_build_object('serviceId', settings.active_service_id),
    jsonb_build_object('serviceId', p_service, 'generation', settings.generation + 1)
  );
  return '{"result":"ok"}';
end;
$$;

-- The pointer and the list come from one statement, so the service in use is always in the list.
create function public.read_email_settings()
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'active_service_id', settings.active_service_id,
    'generation', settings.generation,
    'services', coalesce(
      (select jsonb_agg(to_jsonb(service) order by service.created_at, service.id)
       from public.email_services as service),
      '[]'::jsonb
    )
  )
  from public.email_settings as settings
  where settings.singleton;
$$;

revoke execute on function
  public.read_email_settings(),
  public.save_email_service(uuid, text, uuid, integer, jsonb),
  public.delete_email_service(uuid, text, uuid),
  public.set_active_email_service(uuid, text, uuid, uuid, integer)
from public, anon, authenticated;
grant execute on function
  public.read_email_settings(),
  public.save_email_service(uuid, text, uuid, integer, jsonb),
  public.delete_email_service(uuid, text, uuid),
  public.set_active_email_service(uuid, text, uuid, uuid, integer)
to service_role;
