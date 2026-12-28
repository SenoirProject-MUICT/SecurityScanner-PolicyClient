-- Accounts created with a personal invitation, a join code or a mailed link. The account, the
-- Reviewer membership and the used link are written in Auth's own transaction: all or none.

create schema zentra_joins;
revoke all on schema zentra_joins from public, anon, authenticated;

-- Wrong join codes, counted across API processes. Only a keyed or hashed caller address.
create table zentra_joins.code_failures (
  peer text not null,
  at_time timestamptz not null default clock_timestamp()
);
create index code_failures_peer on zentra_joins.code_failures (peer, at_time);
create index code_failures_time on zentra_joins.code_failures (at_time);

-- Accounts and people each join code has let in during the last day.
create table zentra_joins.code_uses (
  code_hash text not null,
  at_time timestamptz not null default clock_timestamp()
);
create index code_uses_code on zentra_joins.code_uses (code_hash, at_time);
create index code_uses_time on zentra_joins.code_uses (at_time);

-- Links mailed to someone who has no account yet. Holding one proves the address, because it is
-- only ever sent there.
create table zentra_joins.email_proofs (
  digest text primary key check (digest ~ '^[0-9a-f]{64}$'),
  email text not null,
  kind text not null check (kind in ('open', 'join')),
  peer text not null,
  origin text not null,
  generation integer not null,
  job_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create index email_proofs_email on zentra_joins.email_proofs (email, created_at);
create index email_proofs_peer on zentra_joins.email_proofs (peer, created_at);
create index email_proofs_created on zentra_joins.email_proofs (created_at);
revoke all on all tables in schema zentra_joins from public, anon, authenticated;

alter table public.email_outbox drop constraint email_outbox_purpose_check;
alter table public.email_outbox add constraint email_outbox_purpose_check
  check (purpose in ('test', 'invite', 'password_reset', 'email_confirmation', 'registration'));

alter table zentra_admission.reservations
  add column credential_digest text,
  add column proof_digest text,
  add column display_name text,
  add column mail_generation integer;

create or replace function public.purge_auth_admissions() returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update zentra_admission.reservations
  set email = null, user_id = null, purpose = null,
      credential_digest = null, proof_digest = null, display_name = null
  where email is not null and expires_at <= statement_timestamp();

  delete from zentra_admission.reservations
  where consumed_at <= statement_timestamp() - interval '24 hours';

  delete from zentra_joins.code_failures where at_time <= statement_timestamp() - interval '1 day';
  delete from zentra_joins.email_proofs where created_at <= statement_timestamp() - interval '1 day';
  delete from zentra_joins.code_uses where at_time <= statement_timestamp() - interval '1 day';
end;
$$;

-- The workspace of a live code. The share lock makes switching the code off wait for this use,
-- and makes this use wait for a switch-off that is under way.
create function zentra_joins.live_code(p_hash text) returns uuid
language plpgsql set search_path = ''
as $$
declare
  found_workspace uuid;
begin
  select workspace_id into found_workspace from public.workspace_join_codes
  where code_hash = p_hash and revoked_at is null and expires_at > clock_timestamp()
  for share;
  return found_workspace;
end;
$$;

-- Seconds until a code that has let in 50 within a day may be used again, or nothing.
-- Callers hold the join code lock until their own use is written.
create function zentra_joins.used_up(p_hash text) returns integer
language sql set search_path = ''
as $$
  select case when count(*) >= 50 then
    greatest(1, ceil(extract(epoch from min(at_time) + interval '1 day' - clock_timestamp()))::integer)
  end
  from zentra_joins.code_uses
  where code_hash = p_hash and at_time > clock_timestamp() - interval '1 day';
$$;

-- Check a code and count it when wrong. Each address has its own allowance. Past the total for
-- everyone, only addresses that have already been wrong wait, so nobody can block the others.
create function zentra_joins.try_code(p_hash text, p_peer text) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  mine_hour bigint;
  mine_day bigint;
  all_hour bigint;
  all_day bigint;
  wait integer;
  found_workspace uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('zentra.join_codes', 0));
  delete from zentra_joins.code_failures where at_time <= clock_timestamp() - interval '1 day';
  select count(*) filter (where peer = p_peer and at_time > clock_timestamp() - interval '1 hour'),
         count(*) filter (where peer = p_peer),
         count(*) filter (where at_time > clock_timestamp() - interval '1 hour'),
         count(*)
    into mine_hour, mine_day, all_hour, all_day
    from zentra_joins.code_failures;
  wait := case
    when mine_day >= 30 or (mine_day > 0 and all_day >= 500) then 86400
    when mine_hour >= 10 or (mine_hour > 0 and all_hour >= 100) then 3600
  end;
  if wait is not null then
    return jsonb_build_object('error', 'rate_limited', 'retry_after', wait);
  end if;
  found_workspace := zentra_joins.live_code(p_hash);
  if found_workspace is null then
    insert into zentra_joins.code_failures (peer) values (p_peer);
    return '{"error":"admission_unavailable"}';
  end if;
  wait := zentra_joins.used_up(p_hash);
  if wait is not null then
    return jsonb_build_object('error', 'rate_limited', 'retry_after', wait);
  end if;
  return jsonb_build_object('workspace', found_workspace);
end;
$$;

-- A disabled membership is never brought back, whether it is found by account or by address.
create function zentra_joins.disabled(p_workspace uuid, p_user uuid, p_email text) returns boolean
language sql stable set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_memberships
    where workspace_id = p_workspace and status = 'disabled'
      and (user_id = p_user or lower(email) = p_email)
  );
$$;

-- The one way a code or an account-creating link adds a Reviewer.
create function zentra_joins.add_reviewer(
  p_workspace uuid, p_user uuid, p_email text, p_name text, p_invited_by uuid, p_proven boolean
) returns text
language plpgsql set search_path = ''
as $$
declare
  m public.workspace_memberships;
  first_workspace boolean;
begin
  perform 1 from public.workspaces where id = p_workspace for key share;
  if not found then
    return 'gone';
  end if;
  select * into m from public.workspace_memberships
    where workspace_id = p_workspace and (user_id = p_user or lower(email) = p_email)
    order by (status = 'disabled') desc, (user_id = p_user) desc nulls last limit 1
    for update;
  if m.status = 'disabled' then
    return 'disabled';
  end if;
  if m.user_id = p_user and m.status = 'active' then
    return 'already_member';
  end if;
  first_workspace := not exists (
    select 1 from public.workspace_memberships
    where user_id = p_user and status = 'active' and is_default
  );
  -- An old invitation found by address is taken over only by someone who has shown it is theirs.
  -- One already tied to this account stays its only row here.
  if m.status = 'invited' and (p_proven or m.user_id = p_user) then
    update public.workspace_memberships
      set user_id = p_user, email = nullif(p_email, ''), display_name = p_name, role = 'reviewer',
          status = 'active', is_default = first_workspace,
          invited_by = case when p_proven then coalesce(p_invited_by, invited_by) end,
          updated_at = now()
      where id = m.id;
  else
    -- An address another membership still holds is not copied onto the new one.
    insert into public.workspace_memberships
      (workspace_id, user_id, email, display_name, role, status, is_default, invited_by)
    values (p_workspace, p_user, case when m.id is null then nullif(p_email, '') end, p_name,
            'reviewer', 'active', first_workspace, p_invited_by);
  end if;
  return 'joined';
end;
$$;
revoke all on all functions in schema zentra_joins from public, anon, authenticated;

-- check: may this account be created? reserve: the same, then let Auth create exactly it.
-- done: was it created, and what did it join?
create function public.account_admission(p_action text, p_input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_purpose text := p_input->>'purpose';
  v_email text := lower(btrim(p_input->>'email'));
  v_credential text := p_input->>'credential';
  v_proof text := p_input->>'proof';
  v_workspace uuid;
  v_user uuid;
  proof zentra_joins.email_proofs;
  invite public.workspace_email_invites;
  answer jsonb;
begin
  if p_action = 'done' then
    select user_id into v_user from zentra_admission.reservations
      where idempotency_key = (p_input->>'key')::uuid and consumed_at is not null;
    if v_user is null then
      return '{"done":false}';
    end if;
    select id, workspace_id into invite.id, v_workspace from public.workspace_email_invites
      where redeemer = v_user;
    if v_workspace is null then
      select workspace_id into v_workspace from public.workspace_memberships
        where user_id = v_user and status = 'active' limit 1;
    end if;
    return jsonb_build_object('done', true, 'workspaceId', v_workspace, 'inviteId', invite.id);
  end if;

  if p_action not in ('check', 'reserve') or v_purpose not in ('open', 'invite', 'join') then
    raise exception 'Admission unavailable' using errcode = '22023';
  end if;
  if v_proof is not null then
    select * into proof from zentra_joins.email_proofs
      where digest = v_proof and kind = v_purpose and consumed_at is null
        and expires_at > clock_timestamp()
        and generation = (select generation from public.email_settings where singleton);
    if not found then
      return '{"error":"registration_link_unavailable"}';
    end if;
    if proof.email <> v_email then
      return '{"error":"registration_email_mismatch"}';
    end if;
  end if;

  -- A join without a mailed link was allowed because email was off. If the mail settings have
  -- changed since, it is asked for again. Before the code, so the answer says nothing about it.
  if v_purpose = 'join' and v_proof is null and (p_input->>'mailGeneration')::integer
      is distinct from (select generation from public.email_settings where singleton) then
    return '{"error":"email_proof_required"}';
  end if;

  if v_purpose = 'open' then
    if not public.registration_open() then
      return '{"error":"registration_closed"}';
    end if;
  elsif v_purpose = 'join' then
    answer := zentra_joins.try_code(v_credential, p_input->>'peer');
    if answer ? 'error' then
      return answer;
    end if;
    v_workspace := (answer->>'workspace')::uuid;
  else
    select * into invite from public.workspace_email_invites
      where digest = v_credential and cancelled_at is null and consumed_at is null
        and expires_at > clock_timestamp();
    if not found then
      return '{"error":"admission_unavailable"}';
    end if;
    if invite.email <> v_email then
      return '{"error":"invite_account_mismatch"}';
    end if;
    v_workspace := invite.workspace_id;
  end if;

  if exists (select 1 from auth.users where lower(btrim(email)) = v_email) then
    return '{"error":"account_unavailable"}';
  end if;
  if zentra_joins.disabled(v_workspace, null, v_email) then
    return '{"error":"membership_disabled"}';
  end if;

  if p_action = 'reserve' then
    perform public.reserve_auth_admission(
      (p_input->>'userId')::uuid, v_email, (p_input->>'key')::uuid, v_purpose);
    update zentra_admission.reservations
      set credential_digest = v_credential, proof_digest = v_proof,
          display_name = p_input->>'name',
          mail_generation = (p_input->>'mailGeneration')::integer
      where idempotency_key = (p_input->>'key')::uuid;
  end if;
  return '{}';
end;
$$;
revoke all on function public.account_admission(text, jsonb) from public, anon, authenticated;
grant execute on function public.account_admission(text, jsonb) to service_role;

-- As before, and invitations, join codes and mailed links are now checked here under row locks.
create or replace function zentra_admission.check_auth_admission() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  admission zentra_admission.reservations%rowtype;
  invite public.workspace_email_invites;
  proof zentra_joins.email_proofs;
  v_email text := lower(btrim(new.email));
  v_workspace uuid;
  v_invited_by uuid;
  v_job uuid;
  v_generation integer;
begin
  -- No client metadata or confirmation flags. Auth fills those later in this transaction.
  select * into admission from zentra_admission.reservations
  where user_id = new.id and email = v_email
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
    if admission.purpose = 'open' then
      if not public.registration_open() then
        raise exception 'Admission required' using errcode = '42501';
      end if;
    end if;
    -- The same order as registration_email: mail settings first, then join codes.
    if admission.proof_digest is not null or admission.purpose = 'join' then
      select generation into v_generation from public.email_settings where singleton for share;
    end if;
    if admission.purpose = 'join' and admission.proof_digest is null
        and v_generation is distinct from admission.mail_generation then
      raise exception 'Admission required' using errcode = '42501';
    end if;
    if admission.purpose = 'join' then
      perform pg_advisory_xact_lock(hashtextextended('zentra.join_codes', 0));
      v_workspace := zentra_joins.live_code(admission.credential_digest);
      if zentra_joins.used_up(admission.credential_digest) is not null then
        raise exception 'Admission required' using errcode = '42501';
      end if;
    elsif admission.purpose = 'invite' then
      select * into invite from public.workspace_email_invites
        where digest = admission.credential_digest and email = v_email and cancelled_at is null
          and consumed_at is null and expires_at > clock_timestamp()
        for update;
      v_workspace := invite.workspace_id;
      v_invited_by := invite.creator;
    end if;
    if admission.purpose <> 'open' and v_workspace is null then
      raise exception 'Admission required' using errcode = '42501';
    end if;

    if admission.proof_digest is not null then
      update zentra_joins.email_proofs set consumed_at = clock_timestamp()
        where digest = admission.proof_digest and kind = admission.purpose and email = v_email
          and consumed_at is null and expires_at > clock_timestamp() and generation = v_generation
        returning * into proof;
      if not found then
        raise exception 'Admission required' using errcode = '42501';
      end if;
      insert into zentra_proofs.accounts
        (user_id, purpose, email, origin, generation, expires_at, job_id, verified_at)
      values (new.id, 'email_confirmation', v_email, proof.origin, proof.generation,
              proof.expires_at, proof.job_id, clock_timestamp());
      -- Every other link to this address is now useless.
      for v_job in
        update zentra_joins.email_proofs set consumed_at = clock_timestamp()
          where email = v_email and consumed_at is null returning job_id
      loop
        perform public.close_email(v_job, 'cancelled', 'configuration_changed');
      end loop;
      perform public.close_email(proof.job_id, 'cancelled', 'configuration_changed');
    end if;

    if v_workspace is not null then
      -- The audit log names the new account as the one who joined.
      perform set_config('request.jwt.claim.sub', new.id::text, true);
      perform set_config('zentra.invite_id', coalesce(invite.id::text, ''), true);
      if zentra_joins.add_reviewer(v_workspace, new.id, v_email,
          coalesce(admission.display_name, ''), v_invited_by,
          invite.id is not null or admission.proof_digest is not null) <> 'joined' then
        raise exception 'Admission required' using errcode = '42501';
      end if;
      if admission.purpose = 'join' then
        insert into zentra_joins.code_uses (code_hash) values (admission.credential_digest);
      end if;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('zentra.invite_id', '', true);
      if invite.id is not null then
        update public.workspace_email_invites set consumed_at = now(), redeemer = new.id
          where id = invite.id;
        perform public.close_email(invite.job_id, 'cancelled', 'invite_finished');
      end if;
    end if;
  end if;

  update zentra_admission.reservations
    set consumed_at = clock_timestamp(), email = null, credential_digest = null,
        proof_digest = null, display_name = null
  where idempotency_key = admission.idempotency_key;
  return new;
end;
$$;

-- A signed-in person joining with a code, under the same checks.
create function public.join_workspace(p_user uuid, p_name text, p_hash text, p_peer text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_email text;
  answer jsonb;
  outcome text;
begin
  -- Serialises with the other ways this account can gain its first workspace.
  select lower(btrim(coalesce(email, ''))) into v_email from auth.users where id = p_user for update;
  if not found then
    return '{"error":"admission_unavailable"}';
  end if;
  answer := zentra_joins.try_code(p_hash, p_peer);
  if answer ? 'error' then
    return answer;
  end if;
  outcome := zentra_joins.add_reviewer(
    (answer->>'workspace')::uuid, p_user, v_email, p_name, null,
    (public.account_email_status(p_user, v_email)->>'verified')::boolean);
  if outcome = 'joined' then
    insert into zentra_joins.code_uses (code_hash) values (p_hash);
    return jsonb_build_object('workspaceId', answer->>'workspace');
  end if;
  return jsonb_build_object(
    'error', case outcome when 'disabled' then 'membership_disabled'
      when 'already_member' then 'already_member' else 'admission_unavailable' end,
    'workspaceId', answer->>'workspace');
exception when unique_violation then
  return '{"error":"workspace_conflict"}';
end;
$$;
revoke all on function public.join_workspace(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.join_workspace(uuid, text, text, text) to service_role;

-- Queue a link to someone without an account. It always answers the same, and the API calls it
-- after replying, so neither says whether the code or the address could be used.
create function public.registration_email(p_input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_kind text := p_input->>'kind';
  v_email text := lower(btrim(p_input->>'email'));
  v_peer text := p_input->>'peer';
  service public.email_services;
  queued jsonb;
  deadline timestamptz;
begin
  -- The mail settings lock also serialises the limits below.
  select s.* into service from public.email_settings e
    join public.email_services s on s.id = e.active_service_id
    where e.singleton and e.generation = (p_input->>'generation')::integer for update of e;
  if not found then
    return '{}';
  end if;
  delete from zentra_joins.email_proofs where created_at <= clock_timestamp() - interval '1 day';
  if (select count(*) from zentra_joins.email_proofs
        where email = v_email and created_at > clock_timestamp() - interval '1 hour') >= 3
    or (select count(*) from zentra_joins.email_proofs where email = v_email) >= 10
    or (select count(*) from zentra_joins.email_proofs
        where peer = v_peer and created_at > clock_timestamp() - interval '1 hour') >= 10
    or (select count(*) from zentra_joins.email_proofs
        where created_at > clock_timestamp() - interval '1 hour') >= 100 then
    return '{}';
  end if;
  -- Strangers can ask for these, so they never use more than half of the day's emails.
  if (select count(*) from public.email_outbox
        where purpose = 'registration' and created_at > now() - interval '24 hours')
      >= greatest(1, (p_input->>'daily')::integer / 2) then
    return '{}';
  end if;
  if v_kind = 'open' then
    if not public.registration_open() then
      return '{}';
    end if;
  elsif zentra_joins.try_code(p_input->>'credential', v_peer) ? 'error' then
    return '{}';
  end if;
  if exists (select 1 from auth.users where lower(btrim(email)) = v_email) then
    return '{}';
  end if;
  deadline := clock_timestamp() + interval '30 minutes';
  queued := public.queue_email('registration', service.id, service.revision,
    (p_input->>'generation')::integer, p_input->>'payload', null, deadline, 5,
    (p_input->>'daily')::integer, (p_input->>'capacity')::integer);
  if queued->>'id' is null then
    return '{}';
  end if;
  insert into zentra_joins.email_proofs
    (digest, email, kind, peer, origin, generation, job_id, expires_at)
  values (p_input->>'digest', v_email, v_kind, v_peer, p_input->>'origin',
    (p_input->>'generation')::integer, (queued->>'id')::uuid, deadline);
  return '{}';
end;
$$;
revoke all on function public.registration_email(jsonb) from public, anon, authenticated;
grant execute on function public.registration_email(jsonb) to service_role;

-- What a mailed link is for, or nothing when it no longer works.
create function public.registration_link(p_digest text) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'admission', case kind when 'join' then 'joinCode' else 'open' end, 'expiresAt', expires_at)
  from zentra_joins.email_proofs
  where digest = p_digest and consumed_at is null and expires_at > clock_timestamp()
    and generation = (select generation from public.email_settings where singleton);
$$;
revoke all on function public.registration_link(text) from public, anon, authenticated;
grant execute on function public.registration_link(text) to service_role;
