-- B1 installs the boundary without changing existing writers, including signup and seeds.
-- B2 must drain those writers, add the live purpose checks and switch to admin creation
-- before setting enforced = true. Never expose the switch through the API.
create schema zentra_admission;
revoke all on schema zentra_admission from public, anon, authenticated, service_role;

create table zentra_admission.settings (
  singleton boolean primary key default true check (singleton),
  enforced boolean not null
);
insert into zentra_admission.settings (enforced) values (false);

create table zentra_admission.reservations (
  idempotency_key uuid primary key,
  user_id uuid unique,
  email text,
  purpose text check (purpose in ('open', 'setup', 'invite', 'join')),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  check ((user_id is null) = (purpose is null)),
  check (consumed_at is null or user_id is not null),
  check ((email is not null) = (user_id is not null and consumed_at is null))
);
create index reservations_expiry on zentra_admission.reservations (expires_at)
  where email is not null;
create index reservations_consumption on zentra_admission.reservations (consumed_at)
  where consumed_at is not null;

alter table zentra_admission.settings enable row level security;
alter table zentra_admission.reservations enable row level security;
revoke all on all tables in schema zentra_admission from public, anon, authenticated, service_role;

-- Runs independently of enforcement. Keep only the expired unused key and timestamp
-- so a delayed retry cannot start a fresh window. Consumed rows already have no email.
create function public.purge_auth_admissions() returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update zentra_admission.reservations
  set email = null, user_id = null, purpose = null
  where email is not null and expires_at <= statement_timestamp();

  delete from zentra_admission.reservations
  where consumed_at <= statement_timestamp() - interval '24 hours';
end;
$$;
revoke all on function public.purge_auth_admissions() from public, anon, authenticated;
grant execute on function public.purge_auth_admissions() to service_role;

-- Only an identical pending retry succeeds, without extending the two-minute deadline.
-- Used keys are retained for 24 hours after consumption. Expired unused keys stay retired.
create function public.reserve_auth_admission(
  p_user_id uuid, p_email text, p_key uuid, p_purpose text
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  canonical_email text := lower(btrim(p_email));
begin
  if (select enforced from zentra_admission.settings) is not true
     or p_user_id is null or p_key is null
     or nullif(canonical_email, '') is null
     or p_purpose is null or p_purpose not in ('open', 'setup', 'invite', 'join') then
    raise exception 'Admission unavailable' using errcode = '22023';
  end if;

  insert into zentra_admission.reservations (user_id, email, idempotency_key, purpose, expires_at)
  values (p_user_id, canonical_email, p_key, p_purpose, clock_timestamp() + interval '2 minutes')
  on conflict do nothing;

  if not found and not exists (
    select 1 from zentra_admission.reservations
    where user_id = p_user_id and email = canonical_email and idempotency_key = p_key
      and purpose = p_purpose and consumed_at is null and expires_at > clock_timestamp()
    for update
  ) then
    raise exception 'Admission conflict' using errcode = '23505';
  end if;
end;
$$;
revoke all on function public.reserve_auth_admission(uuid, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.reserve_auth_admission(uuid, text, uuid, text) to service_role;

create function zentra_admission.check_auth_admission() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- Only an explicit false preserves legacy behavior. A missing setting fails closed.
  if (select enforced from zentra_admission.settings) is false then
    return new;
  end if;

  -- No client metadata or confirmation flags. Auth fills those later in this transaction.
  update zentra_admission.reservations
  set consumed_at = clock_timestamp(), email = null
  where user_id = new.id and email = lower(btrim(new.email))
    and new.is_anonymous is not true and consumed_at is null and expires_at > clock_timestamp();
  if not found then
    raise exception 'Admission required' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function zentra_admission.check_auth_admission()
  from public, anon, authenticated, service_role;

create trigger check_auth_admission after insert on auth.users
  for each row execute function zentra_admission.check_auth_admission();
