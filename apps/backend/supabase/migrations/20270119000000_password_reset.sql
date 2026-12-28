-- A forgotten password and its one-time link. A link is a row of zentra_proofs.accounts with the
-- purpose 'password_reset': made by the mail sender for a confirmed address, or by the Platform
-- owner (issuer). Only the service API may call anything here.

alter table zentra_proofs.accounts
  alter column job_id drop not null,
  add column issuer uuid,
  add column link_id uuid,
  add column requested_at timestamptz;
create index accounts_digest_idx on zentra_proofs.accounts (digest) where digest is not null;

-- When each account's password last changed: nothing asked for before that becomes a link.
create table zentra_proofs.passwords (
  user_id uuid primary key references auth.users on delete cascade,
  changed_at timestamptz not null
);

-- A reset whose password Auth is writing, or may still be writing. While one is here no other
-- password write starts for the account. 'written' says a password was saved while it ran; such a
-- row holds nobody up and only waits to be read.
create table zentra_proofs.resets (
  user_id uuid primary key references auth.users on delete cascade,
  claim uuid not null,
  issuer uuid,
  state text not null default 'writing' check (state in ('writing', 'unknown', 'written')),
  expires_at timestamptz not null
);

alter table public.platform_audit_log drop constraint platform_audit_log_area_check;
alter table public.platform_audit_log add constraint platform_audit_log_area_check check (
  area in ('update', 'github', 'limits', 'flags', 'maintenance', 'owner', 'scanner', 'email',
           'accounts'));

-- One at a time: single use, the limits and the newest link winning all depend on it.
create function zentra_proofs.lock_resets() returns void language sql set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('zentra.password_reset', 0));
$$;

-- What happened to a link the Platform owner made. The entry never holds the link.
create function zentra_proofs.record_reset(who uuid, maker uuid, what text) returns void
language plpgsql set search_path = '' as $$
begin
  if maker is null then return; end if;
  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  select u.id, left(coalesce(u.email, ''), 120), 'accounts', what,
         jsonb_build_object('targetId', u.id, 'issuerId', maker)
  from auth.users u where u.id = who;
end;
$$;

-- Whether this account still has a reset email to spend: few for one account, and resets never use
-- more than half of the day's emails. p_job is the email being decided, which does not count.
create function zentra_proofs.reset_email_left(who uuid, p_daily integer, p_job uuid)
returns boolean language sql stable set search_path = '' as $$
  select count(*) filter (where requested_by = who) < 10
    and count(*) < greatest(1, p_daily / 2)
  from public.email_outbox
  where purpose = 'password_reset' and requested_by is not null
    and id is distinct from p_job and created_at > now() - interval '24 hours';
$$;

-- A new password, however it was set, ends the open links. One saved by a reset also ends every
-- session here, in Auth's own transaction, so that a late or unanswered write is covered too.
create function zentra_proofs.password_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  job uuid;
  reset zentra_proofs.resets%rowtype;
begin
  insert into zentra_proofs.passwords (user_id, changed_at) values (new.id, clock_timestamp())
    on conflict (user_id) do update set changed_at = excluded.changed_at;
  for job in delete from zentra_proofs.accounts
      where user_id = new.id and purpose = 'password_reset' returning job_id loop
    perform public.close_email(job, 'cancelled', 'configuration_changed');
  end loop;
  update zentra_proofs.resets set state = 'written'
    where user_id = new.id and state <> 'written' and expires_at > clock_timestamp()
    returning * into reset;
  if found then
    delete from auth.sessions where user_id = new.id;
    perform zentra_proofs.record_reset(new.id, reset.issuer, 'accounts.reset_link_used');
  end if;
  return new;
end;
$$;
create trigger end_password_reset_links after update of encrypted_password on auth.users
for each row when (old.encrypted_password is distinct from new.encrypted_password)
execute function zentra_proofs.password_changed();

-- A deleted account takes its waiting confirmation and reset emails with it.
create function zentra_proofs.account_deleted() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  job uuid;
begin
  for job in select id from public.email_outbox
      where state in ('queued', 'sending') and purpose in ('password_reset', 'email_confirmation')
        and (requested_by = old.id
             or id in (select job_id from zentra_proofs.accounts where user_id = old.id))
      for update loop
    perform public.close_email(job, 'cancelled', 'configuration_changed');
  end loop;
  delete from zentra_proofs.accounts where user_id = old.id;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger drop_deleted_account_proofs before delete on auth.users
for each row execute function zentra_proofs.account_deleted();
create trigger drop_soft_deleted_account_proofs after update of deleted_at on auth.users
for each row when (old.deleted_at is null and new.deleted_at is not null)
execute function zentra_proofs.account_deleted();

-- Links made by someone who is no longer the Platform owner end at once.
create function zentra_proofs.owner_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from zentra_proofs.accounts where purpose = 'password_reset' and issuer = old.owner_id;
  return new;
end;
$$;
create trigger end_former_owner_reset_links after update of owner_id on public.platform_setup
for each row when (old.owner_id is distinct from new.owner_id)
execute function zentra_proofs.owner_changed();

-- Anyone may ask, so nothing here looks for an account: the address waits, encrypted, in the mail
-- queue, and the sender decides. A null payload means email is off; the limits still count.
create function public.request_password_reset(
  p_generation integer, p_network text, p_address text, p_payload text,
  p_daily integer, p_capacity integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  anyone constant uuid := '00000000-0000-0000-0000-000000000000';
  service public.email_services%rowtype;
begin
  perform zentra_proofs.lock_resets();
  delete from zentra_proofs.requests where at_time <= clock_timestamp() - interval '1 hour';
  if exists (select 1 from zentra_proofs.requests where action = 'reset_ask'
      and address = p_address and at_time > clock_timestamp() - interval '60 seconds') then
    return '{"accepted":true}';
  end if;
  if (select count(*) from zentra_proofs.requests
        where action = 'reset_ask' and address = p_address) >= 5
    or (select count(*) from zentra_proofs.requests
        where action = 'reset_ask' and network = p_network) >= 20
    or (select count(*) from zentra_proofs.requests where action = 'reset_ask') >= 2000 then
    return '{"retry_after":3600}';
  end if;
  insert into zentra_proofs.requests (action, actor, address, network)
    values ('reset_ask', anyone, p_address, p_network);
  if p_payload is null then return '{"accepted":true}'; end if;
  select s.* into service from public.email_settings e join public.email_services s
    on s.id = e.active_service_id where e.singleton and e.generation = p_generation for update of e;
  if not found then return '{"accepted":true}'; end if;
  -- A full queue or a reached daily limit is not told: the answer is always the same.
  perform public.queue_email('password_reset', service.id, service.revision, p_generation,
    p_payload, null, clock_timestamp() + interval '1 hour', 5, p_daily, p_capacity);
  return '{"accepted":true}';
end;
$$;

-- The sender, with a leased reset email: makes its link if this address may have one. Otherwise
-- the email is dropped untried, so it takes nothing from the day's limit.
create function public.bind_password_reset(
  p_job uuid, p_lease uuid, p_email text, p_origin text, p_digest text, p_daily integer
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  who uuid;
  job public.email_outbox%rowtype;
  prior zentra_proofs.accounts%rowtype;
begin
  perform zentra_proofs.lock_resets();
  select id into who from auth.users
    where lower(btrim(email)) = p_email and deleted_at is null and not is_sso_user
    for no key update;
  select * into job from public.email_outbox where id = p_job and state = 'sending'
    and lease_token = p_lease and purpose = 'password_reset' for update;
  if not found then return false; end if;
  select * into prior from zentra_proofs.accounts
    where user_id = who and purpose = 'password_reset';
  if who is null
    or not exists (select 1 from zentra_proofs.accounts where user_id = who
      and purpose = 'email_confirmation' and verified_at is not null and email = p_email)
    or exists (select 1 from zentra_proofs.passwords
      where user_id = who and changed_at >= job.created_at)
    -- A link asked for or made later stays.
    or prior.requested_at > job.created_at
    or not zentra_proofs.reset_email_left(who, p_daily, job.id) then
    update public.email_outbox set attempts = 0 where id = job.id;
    perform public.close_email(job.id, 'cancelled', 'configuration_changed');
    return false;
  end if;
  update public.email_outbox set requested_by = who where id = job.id;
  if prior.job_id <> job.id then
    perform public.close_email(prior.job_id, 'cancelled', 'configuration_changed');
  end if;
  insert into zentra_proofs.accounts
      (user_id, purpose, email, digest, origin, generation, expires_at, job_id, requested_at)
    values (who, 'password_reset', p_email, p_digest, p_origin, job.generation, job.expires_at,
            job.id, job.created_at)
    on conflict (user_id, purpose) do update set email = excluded.email, digest = excluded.digest,
      origin = excluded.origin, generation = excluded.generation,
      expires_at = excluded.expires_at, job_id = excluded.job_id,
      requested_at = excluded.requested_at, issuer = null, link_id = null;
  return true;
end;
$$;

-- Uses the link up before Auth is asked, so that it cannot work twice.
create function public.claim_password_reset(p_digest text, p_origin text, p_network text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  proof zentra_proofs.accounts%rowtype;
  who uuid;
  owner uuid;
  attempt uuid := gen_random_uuid();
begin
  perform zentra_proofs.lock_resets();
  delete from zentra_proofs.requests where at_time <= clock_timestamp() - interval '1 hour';
  delete from zentra_proofs.resets where expires_at <= clock_timestamp();
  if (select count(*) from zentra_proofs.requests
        where action = 'reset_try' and network = p_network) >= 30
    or (select count(*) from zentra_proofs.requests where action = 'reset_try') >= 2000 then
    return '{"retry_after":3600}';
  end if;
  insert into zentra_proofs.requests (action, actor, address, network)
    values ('reset_try', attempt, '', p_network);
  select user_id into who from zentra_proofs.accounts
    where purpose = 'password_reset' and digest = p_digest;
  -- Auth's row first, then ours, as every other writer does.
  perform 1 from auth.users where id = who and deleted_at is null for no key update;
  if not found then return '{"result":"invalid"}'; end if;
  select a.* into proof from zentra_proofs.accounts a join auth.users u on u.id = a.user_id
    where a.user_id = who and a.purpose = 'password_reset' and a.digest = p_digest
      and a.expires_at > clock_timestamp() and a.origin = p_origin
      and a.email = lower(btrim(u.email))
    for update of a;
  if not found then return '{"result":"invalid"}'; end if;
  if proof.issuer is null then
    if not exists (select 1 from zentra_proofs.accounts where user_id = who
        and purpose = 'email_confirmation' and verified_at is not null and email = proof.email) then
      return '{"result":"invalid"}';
    end if;
  else
    -- Who may hand out a link, and for whom. A Platform owner's account is never reset this way;
    -- recovering it is a step on the server itself, which belongs to the installer.
    select owner_id into owner from public.platform_setup where singleton;
    if proof.issuer is distinct from owner or who = owner then
      return '{"result":"invalid"}';
    end if;
  end if;
  delete from zentra_proofs.resets where user_id = who and state = 'written';
  if exists (select 1 from zentra_proofs.resets where user_id = who) then
    return '{"result":"busy"}';
  end if;
  insert into zentra_proofs.resets (user_id, claim, issuer, expires_at)
    values (who, attempt, proof.issuer, clock_timestamp() + interval '2 minutes');
  update zentra_proofs.accounts set digest = null
    where user_id = who and purpose = 'password_reset';
  -- An email still waiting to be tried again must not bring the link back.
  perform public.close_email(proof.job_id, 'cancelled', 'configuration_changed');
  return jsonb_build_object('user', who, 'claim', attempt);
end;
$$;

-- How Auth answered: 'done', 'rejected' (nothing was written) or 'unknown'. When the trigger has
-- already seen the new password, the answer is 'done' whatever the API saw.
create function public.finish_password_reset(p_user uuid, p_claim uuid, p_outcome text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  reset zentra_proofs.resets%rowtype;
begin
  perform 1 from auth.users where id = p_user for no key update;
  select * into reset from zentra_proofs.resets
    where user_id = p_user and claim = p_claim for update;
  -- Gone, and nobody saw a password saved: never claim that it was.
  if not found then return '{"result":"unknown"}'; end if;
  -- A password was saved, and the trigger has done the rest. A clear refusal stays a refusal.
  if reset.state = 'written' then
    delete from zentra_proofs.resets where user_id = p_user;
    return jsonb_build_object('result',
      case when p_outcome = 'rejected' then 'rejected' else 'done' end);
  end if;
  if p_outcome = 'unknown' then
    -- The write may still land, so it keeps its turn a while. Signing out again is harmless.
    update zentra_proofs.resets set state = 'unknown',
      expires_at = clock_timestamp() + interval '5 minutes' where user_id = p_user;
    delete from auth.sessions where user_id = p_user;
    perform zentra_proofs.record_reset(p_user, reset.issuer, 'accounts.reset_outcome_unknown');
    return '{"result":"unknown"}';
  end if;
  delete from zentra_proofs.resets where user_id = p_user;
  if p_outcome = 'done' then
    delete from auth.sessions where user_id = p_user;
    perform zentra_proofs.record_reset(p_user, reset.issuer, 'accounts.reset_link_used');
  else
    perform zentra_proofs.record_reset(p_user, reset.issuer, 'accounts.reset_link_refused');
  end if;
  return jsonb_build_object('result', p_outcome);
end;
$$;

create function public.password_reset_pending(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from zentra_proofs.resets
    where user_id = p_user and state <> 'written' and expires_at > clock_timestamp());
$$;

-- The Platform owner's link for someone who cannot get one by email. p_email_works says that an
-- emailed link is possible, in which case a confirmed person gets none here.
create function public.create_password_reset_link(
  p_actor uuid, p_name text, p_email text, p_origin text, p_digest text, p_note text,
  p_key uuid, p_email_works boolean, p_daily integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  found_ids uuid[];
  who uuid;
  address text;
  earlier jsonb;
  job uuid;
  link uuid := gen_random_uuid();
  deadline timestamptz := clock_timestamp() + interval '1 hour';
begin
  perform zentra_proofs.lock_resets();
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for share;
  if not found then return '{"result":"forbidden"}'; end if;
  -- The same request again learns what was made, never the link.
  select after into earlier from public.platform_audit_log
    where area = 'accounts' and action = 'accounts.reset_link_made' and actor_id = p_actor
      and after->>'key' = p_key::text;
  if found then
    if earlier->>'email' <> p_email then return '{"result":"idempotency_conflict"}'; end if;
    return jsonb_build_object('id', earlier->>'linkId', 'expiresAt', earlier->>'expiresAt',
                              'replay', true);
  end if;
  select array_agg(id) into found_ids from auth.users
    where lower(btrim(email)) = p_email and deleted_at is null and not is_sso_user;
  if coalesce(cardinality(found_ids), 0) <> 1 then return '{"result":"missing"}'; end if;
  who := found_ids[1];
  if who = p_actor then return '{"result":"own_account"}'; end if;
  select lower(btrim(email)) into address from auth.users where id = who for no key update;
  -- With the reset emails used up, "Forgot password?" sends nothing, so the owner may help.
  if p_email_works and zentra_proofs.reset_email_left(who, p_daily, null) and exists (select 1 from zentra_proofs.accounts where user_id = who
      and purpose = 'email_confirmation' and verified_at is not null and email = address) then
    return '{"result":"use_email"}';
  end if;
  if public.password_reset_pending(who) then
    return '{"result":"busy"}';
  end if;
  if (select count(*) from public.platform_audit_log where area = 'accounts'
        and action = 'accounts.reset_link_made' and at > now() - interval '1 hour'
        and after->>'targetId' = who::text) >= 5
    or (select count(*) from public.platform_audit_log where area = 'accounts'
        and action = 'accounts.reset_link_made' and at > now() - interval '1 hour'
        and actor_id = p_actor) >= 20 then
    return '{"retry_after":3600}';
  end if;
  if (select count(*) from public.platform_audit_log where area = 'accounts'
      and action = 'accounts.reset_link_made' and at > now() - interval '24 hours'
      and actor_id = p_actor) >= 50 then
    return '{"retry_after":86400}';
  end if;
  select job_id into job from zentra_proofs.accounts
    where user_id = who and purpose = 'password_reset';
  perform public.close_email(job, 'cancelled', 'configuration_changed');
  insert into zentra_proofs.accounts (user_id, purpose, email, digest, origin, generation,
      expires_at, requested_at, issuer, link_id)
    values (who, 'password_reset', address, p_digest, p_origin, 0, deadline, clock_timestamp(),
            p_actor, link)
    on conflict (user_id, purpose) do update set email = excluded.email, digest = excluded.digest,
      origin = excluded.origin, generation = 0, expires_at = excluded.expires_at, job_id = null,
      requested_at = excluded.requested_at, issuer = excluded.issuer, link_id = excluded.link_id;
  insert into public.platform_audit_log (actor_id, actor_name, area, action, after, note)
    values (p_actor, left(p_name, 120), 'accounts', 'accounts.reset_link_made',
      jsonb_build_object('targetId', who, 'email', address, 'linkId', link, 'key', p_key,
                         'expiresAt', deadline), p_note);
  return jsonb_build_object('id', link, 'expiresAt', deadline);
end;
$$;

revoke all on all functions in schema zentra_proofs from public, anon, authenticated;
revoke all on function public.request_password_reset, public.bind_password_reset,
  public.claim_password_reset, public.finish_password_reset, public.password_reset_pending,
  public.create_password_reset_link from public, anon, authenticated;
grant execute on function public.request_password_reset, public.bind_password_reset,
  public.claim_password_reset, public.finish_password_reset, public.password_reset_pending,
  public.create_password_reset_link to service_role;
