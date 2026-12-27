-- Only the service API may issue, inspect or consume proofs. Never infer proof from Auth.
create schema zentra_proofs;
revoke all on schema zentra_proofs from public, anon, authenticated;
create table zentra_proofs.accounts (
  user_id uuid references auth.users on delete cascade,
  purpose text not null,
  email text not null,
  digest text,
  origin text not null,
  generation integer not null,
  expires_at timestamptz not null,
  job_id uuid not null,
  verified_at timestamptz,
  primary key (user_id, purpose)
);

-- Sliding window across API workers. Only keyed digests for network and address.
create table zentra_proofs.requests (
  action text not null,
  actor uuid not null,
  address text not null,
  network text not null,
  at_time timestamptz not null default clock_timestamp()
);
create index on zentra_proofs.requests (at_time);
create index on zentra_proofs.requests (action, actor);
create index on zentra_proofs.requests (action, address);
create index on zentra_proofs.requests (action, network);

-- Caller holds the singleton mail settings lock throughout the check and write.
create function zentra_proofs.reserve(
  kind text, who uuid, mailbox text, peer text, individual integer, shared_limit integer
) returns boolean language plpgsql set search_path = '' as $$
begin
  delete from zentra_proofs.requests where at_time <= clock_timestamp() - interval '1 hour';
  if (select count(*) from zentra_proofs.requests where action = kind and actor = who) >= individual
    or (select count(*) from zentra_proofs.requests where action = kind and address = mailbox) >= individual
    or (select count(*) from zentra_proofs.requests where action = kind and network = peer) >= shared_limit
    or (select count(*) from zentra_proofs.requests) >= 10000 then
    return false;
  end if;
  insert into zentra_proofs.requests(action, actor, address, network) values(kind, who, mailbox, peer);
  return true;
end;
$$;

-- Even a change away and back invalidates the marker and any outstanding proof.
create function zentra_proofs.clear_address() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  job uuid;
begin
  for job in delete from zentra_proofs.accounts where user_id = old.id returning job_id loop
    perform public.close_email(job, 'cancelled', 'configuration_changed');
  end loop;
  return new;
end;
$$;
revoke all on all functions in schema zentra_proofs from public, anon, authenticated;
create trigger clear_address_proofs after update of email on auth.users
for each row when (lower(btrim(old.email)) is distinct from lower(btrim(new.email)))
execute function zentra_proofs.clear_address();

create function public.account_email_status(p_user uuid, p_email text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('verified', exists (
    select 1 from zentra_proofs.accounts a join auth.users u on u.id = a.user_id
    where a.user_id = p_user and a.purpose = 'email_confirmation' and a.verified_at is not null
      and a.email = lower(btrim(p_email)) and a.email = lower(btrim(u.email))
  ));
$$;

create function public.request_email_confirmation(
  p_user uuid, p_email text, p_generation integer, p_origin text, p_network text,
  p_address text, p_digest text, p_payload text, p_daily integer, p_capacity integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  service public.email_services%rowtype;
  queued jsonb;
  deadline timestamptz;
  prior zentra_proofs.accounts%rowtype;
begin
  perform 1 from auth.users where id = p_user and lower(btrim(email)) = lower(btrim(p_email))
    and deleted_at is null and btrim(email) <> '' for no key update;
  if not found then return '{"accepted":true}'; end if;
  select s.* into service from public.email_settings e join public.email_services s
    on s.id = e.active_service_id where e.singleton and e.generation = p_generation for update of e;
  if not found then return '{"result":"off"}'; end if;
  select * into prior from zentra_proofs.accounts
    where user_id = p_user and purpose = 'email_confirmation';
  if prior.verified_at is not null then return '{"accepted":true}'; end if;
  if (select count(*) from public.email_outbox
      where requested_by = p_user and purpose = 'email_confirmation'
        and created_at > now() - interval '24 hours') >= 10
    or not zentra_proofs.reserve('send', p_user, p_address, p_network, 5, 20) then
    return '{"retry_after":3600}';
  end if;
  deadline := clock_timestamp() + interval '30 minutes';
  queued := public.queue_email('email_confirmation', service.id, service.revision, p_generation,
    p_payload, p_user, deadline, 5, p_daily, p_capacity);
  if queued->>'id' is null then return queued; end if;
  if prior.job_id is not null then
    perform public.close_email(prior.job_id, 'cancelled', 'configuration_changed');
  end if;
  insert into zentra_proofs.accounts(user_id, purpose, email, digest, origin, generation, expires_at, job_id)
    values (p_user, 'email_confirmation', lower(btrim(p_email)), p_digest, p_origin,
            p_generation, deadline, (queued->>'id')::uuid)
    on conflict (user_id, purpose) do update set digest = excluded.digest, origin = excluded.origin,
      generation = excluded.generation, expires_at = excluded.expires_at, job_id = excluded.job_id,
      email = excluded.email;
  return '{"accepted":true}';
end;
$$;

create function public.complete_email_confirmation(
  p_user uuid, p_email text, p_generation integer, p_origin text, p_network text,
  p_address text, p_digest text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  verified timestamptz;
  job uuid;
begin
  perform 1 from auth.users where id = p_user and lower(btrim(email)) = lower(btrim(p_email))
    and deleted_at is null for no key update;
  if not found then return '{"result":"invalid"}'; end if;
  perform 1 from public.email_settings where singleton and active_service_id is not null
    and generation = p_generation for update;
  if not found then return '{"result":"off"}'; end if;
  if not zentra_proofs.reserve('complete', p_user, p_address, p_network, 20, 100) then
    return '{"retry_after":3600}';
  end if;
  update zentra_proofs.accounts set verified_at = clock_timestamp(), digest = null
    where user_id = p_user and purpose = 'email_confirmation' and email = lower(btrim(p_email))
      and digest = p_digest and expires_at > clock_timestamp() and verified_at is null
      and origin = p_origin and generation = p_generation
    returning verified_at, job_id into verified, job;
  if not found then return '{"result":"invalid"}'; end if;
  perform public.close_email(job, 'cancelled', 'configuration_changed');
  return jsonb_build_object('emailVerified', true, 'verifiedAt', verified);
end;
$$;

revoke all on function public.account_email_status, public.request_email_confirmation,
  public.complete_email_confirmation from public, anon, authenticated;
grant execute on function public.account_email_status, public.request_email_confirmation,
  public.complete_email_confirmation to service_role;
