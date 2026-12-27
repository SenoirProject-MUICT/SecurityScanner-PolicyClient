-- Live checks for the Auth admission boundary. While registration is open and enforcement is off,
-- which is every upgraded server, accounts are created as before. Otherwise Auth can only insert an
-- account that holds a reservation, and the reservation is checked again inside that transaction.

-- Open unless switched off. A read that fails raises, so callers treat it as closed.
create function public.registration_open() returns boolean
language sql stable set search_path = ''
as $$
  select coalesce(
    (select enabled from public.feature_flags where key = 'openRegistration'), true
  );
$$;
revoke all on function public.registration_open() from public, anon, authenticated;
grant execute on function public.registration_open() to service_role;

-- As before, and a claim without a code is refused: comparing with null would not refuse it.
create or replace function public.claim_platform_owner(p_user_id uuid, p_code_hash text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  current_row public.platform_setup%rowtype;
begin
  select * into current_row from public.platform_setup where singleton for update;
  if not found then
    return 'invalid';
  end if;
  if current_row.owner_id is not null then
    return 'completed';
  end if;
  if p_code_hash is null
    or current_row.setup_code_hash is null
    or current_row.setup_code_expires_at <= now()
    or current_row.setup_code_hash <> p_code_hash then
    return 'invalid';
  end if;
  update public.platform_setup
     set owner_id = p_user_id,
         claimed_at = now(),
         setup_code_hash = null,
         setup_code_expires_at = null,
         updated_at = now()
   where singleton;
  return 'claimed';
end;
$$;

alter table zentra_admission.reservations add column setup_code_hash text;

-- A reservation admits nothing by itself, so it no longer depends on enforcement being on.
create or replace function public.reserve_auth_admission(
  p_user_id uuid, p_email text, p_key uuid, p_purpose text
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  canonical_email text := lower(btrim(p_email));
begin
  if p_user_id is null or p_key is null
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

-- The first owner: the reservation carries the setup code the API has just checked.
create function public.reserve_setup_admission(
  p_user_id uuid, p_email text, p_key uuid, p_code_hash text
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.reserve_auth_admission(p_user_id, p_email, p_key, 'setup');
  update zentra_admission.reservations set setup_code_hash = p_code_hash
  where idempotency_key = p_key;
end;
$$;
revoke all on function public.reserve_setup_admission(uuid, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.reserve_setup_admission(uuid, text, uuid, text) to service_role;

create or replace function zentra_admission.check_auth_admission() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  admission zentra_admission.reservations%rowtype;
begin
  -- No client metadata or confirmation flags. Auth fills those later in this transaction.
  select * into admission from zentra_admission.reservations
  where user_id = new.id and email = lower(btrim(new.email))
    and new.is_anonymous is not true and consumed_at is null and expires_at > clock_timestamp()
  for update;

  if admission.purpose = 'setup' then
    -- Makes this account the owner in the same transaction. A reservation without a code claims
    -- nothing.
    if public.claim_platform_owner(new.id, admission.setup_code_hash) <> 'claimed' then
      raise exception 'Admission required' using errcode = '42501';
    end if;
  else
    -- Settings changes hold this row for update: wait, then read their result.
    perform 1 from public.platform_setup where singleton for share;
    if admission.purpose is null then
      -- Only an explicit false keeps the legacy path. A missing enforcement row fails closed.
      if (select enforced from zentra_admission.settings) is false and public.registration_open() then
        return new;
      end if;
      raise exception 'Admission required' using errcode = '42501';
    end if;
    -- Invitations and join codes have no live check yet, so they admit nobody.
    if admission.purpose <> 'open' or not public.registration_open() then
      raise exception 'Admission required' using errcode = '42501';
    end if;
  end if;

  update zentra_admission.reservations set consumed_at = clock_timestamp(), email = null
  where idempotency_key = admission.idempotency_key;
  return new;
end;
$$;
