-- The queue of emails waiting to be sent, its leases and limits, and how each saved service last
-- did. Only adds to 20270102030000.

alter table public.email_services
  add column last_sent_at timestamptz,
  add column failed_at timestamptz,
  add column failure_code text check (char_length(failure_code) <= 40);

alter table public.email_service_tests
  add column failure_code text check (char_length(failure_code) <= 40),
  add column updated_at timestamptz not null default now(),
  add column idempotency_key uuid,
  add column requested_by_name text not null default ''
    check (char_length(requested_by_name) <= 120);
create unique index email_service_tests_key_idx
  on public.email_service_tests (requested_by, idempotency_key);

create table public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  purpose text not null
    check (purpose in ('test', 'invite', 'password_reset', 'email_confirmation')),
  -- The service, its revision and the settings generation this email was queued under. It is
  -- never sent under any other. Deleting keeps the row, which the limits count.
  service_id uuid references public.email_services on delete set null,
  revision integer not null,
  generation integer not null,
  test_id uuid references public.email_service_tests on delete set null,
  requested_by uuid references auth.users on delete set null,
  -- Encrypted by the API: the address and what goes into the message.
  payload_ciphertext text,
  state text not null default 'queued'
    check (state in ('queued', 'sending', 'submitted', 'failed', 'cancelled')),
  failure_code text check (char_length(failure_code) <= 40),
  attempts integer not null default 0,
  max_attempts integer not null check (max_attempts between 1 and 5),
  next_attempt_at timestamptz not null default now(),
  expires_at timestamptz not null,
  lease_token uuid,
  lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  -- Nothing readable is kept once an email is sent or dropped.
  check ((state in ('queued', 'sending')) = (payload_ciphertext is not null))
);
create index email_outbox_due_idx on public.email_outbox (next_attempt_at) where state = 'queued';
create index email_outbox_leased_idx on public.email_outbox (lease_expires_at)
  where state = 'sending';
create index email_outbox_created_idx on public.email_outbox (created_at);
create index email_outbox_requester_idx on public.email_outbox (requested_by, created_at);
create index email_outbox_service_idx on public.email_outbox (service_id);
create index email_outbox_test_idx on public.email_outbox (test_id);

alter table public.email_outbox enable row level security;
revoke all on public.email_outbox from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.email_outbox to service_role;

-- Whether a queued email still belongs to the settings it was queued under. A test is for one
-- revision of any saved service; everything else is for the service in use.
create function public.email_is_current(job public.email_outbox)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1
    from public.email_settings as settings
    join public.email_services as service on service.id = job.service_id
    where settings.singleton
      and settings.generation = job.generation
      and service.revision = job.revision
      and case when job.purpose = 'test'
        then exists (
          select 1 from public.platform_setup where singleton and owner_id = job.requested_by
        )
        else settings.active_service_id = job.service_id
      end
  );
$$;

-- Ends a waiting or leased email: its contents are dropped, and its test, if it has one, says how
-- it went. A test that was tried is in the platform audit log, without an address.
create function public.close_email(p_id uuid, p_state text, p_code text)
returns void language plpgsql set search_path = '' as $$
declare
  job public.email_outbox%rowtype;
  test public.email_service_tests%rowtype;
begin
  update public.email_outbox
  set state = p_state,
      failure_code = p_code,
      payload_ciphertext = null,
      lease_token = null,
      lease_expires_at = null,
      finished_at = now()
  where id = p_id and state in ('queued', 'sending')
  returning * into job;
  if not found or job.test_id is null then return; end if;

  update public.email_service_tests
  set state = p_state,
      failure_code = p_code,
      updated_at = now(),
      valid_until = case when p_state = 'submitted' then now() + interval '10 minutes' end
  where id = job.test_id
  returning * into test;

  if p_state <> 'cancelled' then
    insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
    values (
      test.requested_by, test.requested_by_name, 'email',
      case when p_state = 'submitted' then 'email.test_sent' else 'email.test_failed' end,
      jsonb_build_object(
        'serviceId', test.service_id, 'revision', test.revision, 'reason', p_code
      )
    );
  end if;
end;
$$;

-- Adds one email within the day's and the queue's limits. Whatever an email is about queues it
-- in the same transaction. The lock on the settings row keeps the counts exact.
create function public.queue_email(
  p_purpose text, p_service uuid, p_revision integer, p_generation integer, p_payload text,
  p_requested_by uuid, p_expires_at timestamptz, p_max_attempts integer,
  p_daily_limit integer, p_queue_limit integer
) returns jsonb language plpgsql set search_path = '' as $$
declare
  today integer;
  oldest timestamptz;
  queued uuid;
begin
  perform 1 from public.email_settings where singleton for update;
  if (select count(*) from public.email_outbox where state in ('queued', 'sending'))
      >= p_queue_limit then
    return jsonb_build_object('result', 'queue_full', 'retry_after', 60);
  end if;

  select count(*), min(created_at) into today, oldest
  from public.email_outbox
  where created_at > now() - interval '24 hours' and (state <> 'cancelled' or attempts > 0);
  if today >= p_daily_limit then
    return jsonb_build_object(
      'result', 'daily_limit',
      'retry_after',
      greatest(60, ceil(extract(epoch from oldest + interval '24 hours' - now()))::integer)
    );
  end if;

  insert into public.email_outbox (
    purpose, service_id, revision, generation, payload_ciphertext, requested_by, expires_at,
    max_attempts
  ) values (
    p_purpose, p_service, p_revision, p_generation, p_payload, p_requested_by, p_expires_at,
    p_max_attempts
  ) returning id into queued;
  return jsonb_build_object('id', queued);
end;
$$;

-- One test email to the owner who asks. It is tried once: a test is never repeated on its own.
create function public.start_email_test(
  p_actor uuid, p_name text, p_service uuid, p_revision integer, p_generation integer,
  p_key uuid, p_payload text, p_tests_per_hour integer, p_daily_limit integer,
  p_queue_limit integer
) returns jsonb language plpgsql set search_path = '' as $$
declare
  settings public.email_settings%rowtype;
  target public.email_services%rowtype;
  test public.email_service_tests%rowtype;
  recent integer;
  oldest timestamptz;
  queued jsonb;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return '{"result":"forbidden"}'; end if;
  select * into settings from public.email_settings where singleton for update;

  select * into test from public.email_service_tests
  where requested_by = p_actor and idempotency_key = p_key;
  if found then
    if test.service_id = p_service
        and test.revision = p_revision
        and test.generation = p_generation then
      return to_jsonb(test);
    end if;
    return '{"result":"idempotency_conflict"}';
  end if;

  if settings.generation is distinct from p_generation then
    return '{"result":"generation_conflict"}';
  end if;
  select * into target from public.email_services where id = p_service for update;
  if not found then return '{"result":"missing"}'; end if;
  if target.revision is distinct from p_revision then
    return '{"result":"revision_conflict"}';
  end if;

  -- Counted in the queue, which deleting a service does not empty.
  select count(*), min(created_at) into recent, oldest
  from public.email_outbox
  where requested_by = p_actor and purpose = 'test' and created_at > now() - interval '1 hour';
  if recent >= p_tests_per_hour then
    return jsonb_build_object(
      'result', 'test_limit',
      'retry_after',
      greatest(60, ceil(extract(epoch from oldest + interval '1 hour' - now()))::integer)
    );
  end if;

  queued := public.queue_email(
    'test', target.id, target.revision, settings.generation, p_payload, p_actor,
    now() + interval '10 minutes', 1, p_daily_limit, p_queue_limit
  );
  if queued ? 'result' then return queued; end if;

  insert into public.email_service_tests (
    service_id, revision, generation, requested_by, requested_by_name, idempotency_key
  ) values (
    target.id, target.revision, settings.generation, p_actor, left(p_name, 120), p_key
  ) returning * into test;
  update public.email_outbox set test_id = test.id where id = (queued ->> 'id')::uuid;
  return to_jsonb(test);
end;
$$;

-- Leases one email that is due to one sender. A lease that ran out is taken up again, unless the
-- email has had all its attempts. What no longer fits the settings is dropped on the way.
create function public.claim_email(p_lease_seconds integer)
returns jsonb language plpgsql set search_path = '' as $$
declare
  job public.email_outbox%rowtype;
begin
  loop
    select * into job from public.email_outbox
    where (state = 'queued' and next_attempt_at <= now())
       or (state = 'sending' and lease_expires_at <= now())
    order by purpose <> 'test', next_attempt_at, id
    limit 1
    for update skip locked;
    if not found then return null; end if;

    if job.expires_at <= now() or job.attempts >= job.max_attempts then
      perform public.close_email(job.id, 'failed', 'attempts_exhausted');
    elsif not public.email_is_current(job) then
      perform public.close_email(job.id, 'cancelled', 'configuration_changed');
    else
      exit;
    end if;
  end loop;

  update public.email_outbox
  set state = 'sending',
      attempts = attempts + 1,
      lease_token = gen_random_uuid(),
      lease_expires_at = now() + make_interval(secs => p_lease_seconds)
  where id = job.id
  returning * into job;
  update public.email_service_tests set state = 'sending', updated_at = now()
  where id = job.test_id;

  return jsonb_build_object(
    'id', job.id,
    'purpose', job.purpose,
    'attempts', job.attempts,
    'lease_token', job.lease_token,
    'payload_ciphertext', job.payload_ciphertext,
    'service', (select to_jsonb(s) from public.email_services as s where s.id = job.service_id)
  );
end;
$$;

-- Records one attempt, only for the sender that still holds the lease. p_outcome is 'submitted',
-- 'failed' or 'retry'.
create function public.finish_email(
  p_id uuid, p_token uuid, p_outcome text, p_code text, p_delay_seconds integer,
  p_service_fault boolean
) returns jsonb language plpgsql set search_path = '' as $$
declare
  job public.email_outbox%rowtype;
  due timestamptz := now() + make_interval(secs => p_delay_seconds);
  ended text := case when p_outcome = 'submitted' then 'submitted' else 'failed' end;
begin
  select * into job from public.email_outbox
  where id = p_id and state = 'sending' and lease_token = p_token
  for update;
  if not found then return '{"result":"lost"}'; end if;

  -- What the attempt says about the service, unless it has been edited since.
  if p_outcome = 'submitted' then
    update public.email_services
    set last_sent_at = now(), failed_at = null, failure_code = null
    where id = job.service_id and revision = job.revision;
  elsif p_service_fault then
    update public.email_services
    set failed_at = coalesce(failed_at, now()), failure_code = p_code
    where id = job.service_id and revision = job.revision;
  end if;

  if p_outcome = 'retry' and job.attempts < job.max_attempts and due < job.expires_at then
    if not public.email_is_current(job) then
      perform public.close_email(job.id, 'cancelled', 'configuration_changed');
      return '{"result":"cancelled"}';
    end if;
    update public.email_outbox
    set state = 'queued',
        failure_code = p_code,
        next_attempt_at = due,
        lease_token = null,
        lease_expires_at = null
    where id = job.id;
    update public.email_service_tests
    set state = 'queued', failure_code = p_code, updated_at = now()
    where id = job.test_id;
    return '{"result":"queued"}';
  end if;

  perform public.close_email(job.id, ended, p_code);
  return jsonb_build_object('result', ended);
end;
$$;

-- Finished emails and old tests are kept for a month.
create function public.purge_emails()
returns void language sql set search_path = '' as $$
  delete from public.email_outbox where finished_at < now() - interval '30 days';
  delete from public.email_service_tests where created_at < now() - interval '30 days';
$$;

-- As in 20270102030000, but it locks the service's queued emails before the service itself. Every
-- sender function takes them in that order, so a deletion and a sender cannot deadlock.
create or replace function public.delete_email_service(p_actor uuid, p_name text, p_id uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  active uuid;
  removed public.email_services%rowtype;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return '{"result":"forbidden"}'; end if;
  select active_service_id into active from public.email_settings where singleton for update;
  if active = p_id then return '{"result":"active"}'; end if;
  perform 1 from public.email_outbox where service_id = p_id order by id for update;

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

-- Switching or turning email off drops what waited for the old settings; nothing moves to the
-- next service. A send already under way may finish.
create function public.cancel_old_emails()
returns trigger language plpgsql set search_path = '' as $$
begin
  -- Locked first: a row that a sender claims meanwhile is looked at again once that commits, is no
  -- longer queued, and keeps its real result.
  perform public.close_email(waiting.id, 'cancelled', 'configuration_changed')
  from (
    select id from public.email_outbox
    where state = 'queued' and generation < new.generation
    for update
  ) as waiting;
  return null;
end;
$$;
create trigger email_settings_cancel_old_emails
after update of generation on public.email_settings
for each row execute function public.cancel_old_emails();

-- A changed service has not failed yet.
create function public.clear_email_failure()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.failed_at := null;
  new.failure_code := null;
  return new;
end;
$$;
create trigger email_services_clear_failure
before update of revision on public.email_services
for each row when (old.revision is distinct from new.revision)
execute function public.clear_email_failure();

revoke execute on function
  public.email_is_current(public.email_outbox),
  public.close_email(uuid, text, text),
  public.queue_email(text, uuid, integer, integer, text, uuid, timestamptz, integer, integer, integer),
  public.start_email_test(uuid, text, uuid, integer, integer, uuid, text, integer, integer, integer),
  public.claim_email(integer),
  public.finish_email(uuid, uuid, text, text, integer, boolean),
  public.purge_emails(),
  public.cancel_old_emails(),
  public.clear_email_failure()
from public, anon, authenticated;
grant execute on function
  public.email_is_current(public.email_outbox),
  public.close_email(uuid, text, text),
  public.queue_email(text, uuid, integer, integer, text, uuid, timestamptz, integer, integer, integer),
  public.start_email_test(uuid, text, uuid, integer, integer, uuid, text, integer, integer, integer),
  public.claim_email(integer),
  public.finish_email(uuid, uuid, text, text, integer, boolean),
  public.purge_emails()
to service_role;
