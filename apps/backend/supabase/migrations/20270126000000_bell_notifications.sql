-- B1 bell notifications and neutral notification events (KAN-120).
--
-- Writes each event once in public.notification_events (server-only) so bell notifications now,
-- and Slack/Discord/email later, can read the same safe record. Updates scan review assignment
-- links to open the review directly, adds atomic cooldown and blocked-PR rules, and removes the
-- two obsolete notification rules that never sent anything while preserving all other saved rules.

create table public.notification_events (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces(id) on delete cascade,
  category     text not null check (category in ('app', 'workspace', 'account')),
  type         text not null check (type ~ '^(app|workspace|account)\.[a-z_]+$'),
  subject_type text check (char_length(subject_type) <= 40),
  subject_id   text check (char_length(subject_id) <= 200),
  actor_id     uuid references auth.users(id) on delete set null,
  link         text check (link ~ '^/([^/\\]|$)'),
  data         jsonb not null default '{}'::jsonb
                 check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 4096),
  dedupe_key   text,
  occurred_at  timestamptz not null default now()
);

-- Non-partial so PostgREST and ON CONFLICT can target it; null keys never collide.
create unique index notification_events_dedupe_idx
  on public.notification_events (type, dedupe_key);
create index notification_events_subject_idx
  on public.notification_events (workspace_id, type, subject_type, subject_id, occurred_at desc)
  where subject_id is not null;
create index notification_events_workspace_time_idx
  on public.notification_events (workspace_id, occurred_at desc);
create index notification_events_retention_idx
  on public.notification_events (occurred_at);

alter table public.notification_events enable row level security;

revoke all on public.notification_events from public, anon, authenticated;
grant select, insert on public.notification_events to service_role;

alter table public.notifications
  add column event_id uuid references public.notification_events(id) on delete set null;

create index notifications_event_idx
  on public.notifications (event_id)
  where event_id is not null;

-- Track when a repository was linked so historical scans run before linking are never reported.
alter table public.repositories
  add column last_linked_at timestamptz;

update public.repositories
set last_linked_at = coalesce(last_gap_ended_at, created_at)
where is_linked and connection_id is not null;

create function public.mark_repository_linked()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.is_linked and new.connection_id is not null
    and (tg_op = 'INSERT' or not (coalesce(old.is_linked, false) and old.connection_id is not null))
  then
    new.last_linked_at := now();
  end if;
  return new;
end;
$$;

create trigger repositories_mark_linked
  before insert or update of is_linked, connection_id on public.repositories
  for each row execute function public.mark_repository_linked();

revoke execute on function public.mark_repository_linked() from public, anon, authenticated;

-- Atomically record one neutral event, optionally suppressing repeats inside a sliding cooldown.
create function public.record_notification_event(
  p_type text,
  p_category text,
  p_workspace_id uuid default null,
  p_subject_type text default null,
  p_subject_id text default null,
  p_actor_id uuid default null,
  p_link text default null,
  p_data jsonb default '{}'::jsonb,
  p_dedupe_key text default null,
  p_cooldown_seconds integer default null
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_event_id uuid;
begin
  if p_cooldown_seconds is not null and p_cooldown_seconds > 0
    and p_subject_type is not null and p_subject_id is not null
  then
    perform pg_advisory_xact_lock(
      hashtextextended(
        coalesce(p_workspace_id::text, '') || ':' || p_type || ':' || p_subject_type || ':' || p_subject_id,
        0
      )
    );
    if exists (
      select 1 from public.notification_events as ev
      where ev.workspace_id is not distinct from p_workspace_id
        and ev.type = p_type
        and ev.subject_type = p_subject_type
        and ev.subject_id = p_subject_id
        and ev.occurred_at > now() - make_interval(secs => p_cooldown_seconds)
    ) then
      return null;
    end if;
  end if;

  insert into public.notification_events (
    workspace_id, category, type, subject_type, subject_id, actor_id, link, data, dedupe_key
  )
  values (
    p_workspace_id, p_category, p_type, p_subject_type, p_subject_id, p_actor_id,
    p_link, coalesce(p_data, '{}'::jsonb), p_dedupe_key
  )
  on conflict (type, dedupe_key) do nothing
  returning id into v_event_id;

  return v_event_id;
end;
$$;

revoke all on function public.record_notification_event(
  text, text, uuid, text, text, uuid, text, jsonb, text, integer
) from public, anon, authenticated;
grant execute on function public.record_notification_event(
  text, text, uuid, text, text, uuid, text, jsonb, text, integer
) to service_role;

-- Claim a neutral event when a trusted scan blocks a pull request:
--   * never older than 24 hours
--   * never an initial/historical reconciliation import brought in by connecting or re-linking
--   * once per pull request; again only after a passing scan and at most once per 24 hours
create function public.claim_scan_blocked_event(
  p_repository_id uuid,
  p_provider_run_id bigint,
  p_run_attempt integer
)
returns table (
  event_id uuid,
  workspace_id uuid,
  repository_id uuid,
  repository text,
  number integer,
  merge_request_id uuid,
  scan_run_id uuid
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run public.scan_runs;
  v_repo public.repositories;
  v_subject_id text;
  v_prev public.notification_events;
  v_prev_run public.scan_runs;
  v_passed_since boolean;
  v_link text;
  v_event_id uuid;
begin
  select * into v_run
  from public.scan_runs as run
  where run.repository_id = p_repository_id
    and run.provider_run_id = p_provider_run_id
    and run.run_attempt = p_run_attempt;

  if not found
    or v_run.status <> 'completed'
    or v_run.authority <> 'trusted'
    or not v_run.is_current_trusted
    or v_run.verdict is distinct from 'block'
    or v_run.pr_number is null
    or v_run.completed_at is null
    or v_run.completed_at < now() - interval '24 hours'
  then
    return;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('scan-blocked:' || v_run.repository_id::text || ':' || v_run.pr_number::text, 0)
  );

  select * into v_repo
  from public.repositories as repo
  where repo.id = v_run.repository_id
    and repo.workspace_id = v_run.workspace_id;

  if not found or not v_repo.is_linked or v_repo.connection_id is null then
    return;
  end if;

  if v_run.source = 'reconciliation' then
    if v_repo.last_synced_at is null
      or v_repo.last_linked_at is null
      or v_run.completed_at < v_repo.last_linked_at
      or (v_repo.last_gap_ended_at is not null and v_run.completed_at < v_repo.last_gap_ended_at)
    then
      return;
    end if;
  end if;

  v_subject_id := format('%s:%s', v_run.repository_id, v_run.pr_number);

  select * into v_prev
  from public.notification_events as ev
  where ev.workspace_id = v_run.workspace_id
    and ev.type = 'workspace.scan_blocked'
    and ev.subject_type = 'pull_request'
    and ev.subject_id = v_subject_id
  order by ev.occurred_at desc
  limit 1;

  if found then
    if v_prev.occurred_at > now() - interval '24 hours' then
      return;
    end if;

    if (v_prev.data ->> 'scan_run_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      select * into v_prev_run
      from public.scan_runs as sr
      where sr.id = (v_prev.data ->> 'scan_run_id')::uuid;
    end if;

    if v_prev_run.id is not null and v_prev_run.completed_at is not null then
      select exists (
        select 1 from public.scan_runs as pass_run
        where pass_run.workspace_id = v_run.workspace_id
          and pass_run.repository_id = v_run.repository_id
          and pass_run.pr_number = v_run.pr_number
          and pass_run.status = 'completed'
          and pass_run.authority = 'trusted'
          and pass_run.verdict in ('allow', 'nothing_to_scan')
          and pass_run.completed_at is not null
          and (pass_run.completed_at, pass_run.provider_run_id, pass_run.run_attempt)
              > (v_prev_run.completed_at, v_prev_run.provider_run_id, v_prev_run.run_attempt)
          and (pass_run.completed_at, pass_run.provider_run_id, pass_run.run_attempt)
              < (v_run.completed_at, v_run.provider_run_id, v_run.run_attempt)
      ) into v_passed_since;
    else
      select exists (
        select 1 from public.scan_runs as pass_run
        where pass_run.workspace_id = v_run.workspace_id
          and pass_run.repository_id = v_run.repository_id
          and pass_run.pr_number = v_run.pr_number
          and pass_run.status = 'completed'
          and pass_run.authority = 'trusted'
          and pass_run.verdict in ('allow', 'nothing_to_scan')
          and pass_run.completed_at is not null
          and pass_run.completed_at > v_prev.occurred_at
          and pass_run.completed_at < v_run.completed_at
      ) into v_passed_since;
    end if;

    if not coalesce(v_passed_since, false) then
      return;
    end if;
  end if;

  v_link := case
    when v_run.merge_request_id is not null then
      format('/%s/repositories/%s/%s', v_run.workspace_id, v_run.repository_id, v_run.merge_request_id)
    else
      format('/%s/repositories/%s/scans/%s', v_run.workspace_id, v_run.repository_id, v_run.id)
  end;

  insert into public.notification_events (
    workspace_id, category, type, subject_type, subject_id, link, data, dedupe_key
  )
  values (
    v_run.workspace_id,
    'workspace',
    'workspace.scan_blocked',
    'pull_request',
    v_subject_id,
    v_link,
    jsonb_strip_nulls(jsonb_build_object(
      'repository_id', v_run.repository_id,
      'repository', v_repo.full_name,
      'number', v_run.pr_number,
      'merge_request_id', v_run.merge_request_id,
      'scan_run_id', v_run.id
    )),
    format('scan-blocked:%s:%s:%s', v_run.repository_id, v_run.pr_number, v_run.id)
  )
  on conflict (type, dedupe_key) do nothing
  returning id into v_event_id;

  if v_event_id is null then
    return;
  end if;

  return query select
    v_event_id,
    v_run.workspace_id,
    v_run.repository_id,
    v_repo.full_name,
    v_run.pr_number,
    v_run.merge_request_id,
    v_run.id;
end;
$$;

revoke all on function public.claim_scan_blocked_event(uuid, bigint, integer)
  from public, anon, authenticated;
grant execute on function public.claim_scan_blocked_event(uuid, bigint, integer)
  to service_role;

-- Direct link to the review itself, plus a neutral event for fresh/manual assignments.
create or replace function public.log_scan_review_assignment(
  p_review public.scan_reviews, p_previous_assignee uuid, p_actor uuid, p_kind text
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  event_id bigint;
  v_event_uuid uuid;
  v_link text;
  v_repo_name text;
  v_run public.scan_runs;
  v_repo public.repositories;
  v_emit_event boolean := false;
begin
  insert into public.scan_review_events (review_id, workspace_id, scan_run_id, kind, actor_id, details)
  values (p_review.id, p_review.workspace_id, p_review.scan_run_id, p_kind, p_actor,
    jsonb_build_object('previous_assignee_id', p_previous_assignee, 'assignee_id', p_review.assignee_id))
  returning id into event_id;

  v_link := format('/%s/security-reviews/%s', p_review.workspace_id, p_review.id);

  select * into v_repo from public.repositories
  where id = p_review.repository_id and workspace_id = p_review.workspace_id;
  v_repo_name := v_repo.full_name;

  if p_kind in ('taken', 'reassigned') then
    v_emit_event := true;
  else
    select * into v_run from public.scan_runs where id = p_review.scan_run_id;
    if found
      and v_run.completed_at is not null
      and v_run.completed_at >= now() - interval '24 hours'
      and (
        v_run.source <> 'reconciliation'
        or (
          v_repo.last_synced_at is not null
          and v_repo.last_linked_at is not null
          and v_run.completed_at >= v_repo.last_linked_at
          and (v_repo.last_gap_ended_at is null or v_run.completed_at >= v_repo.last_gap_ended_at)
        )
      )
    then
      v_emit_event := true;
    end if;
  end if;

  if p_review.assignee_id is not null and v_emit_event then
    insert into public.notification_events (
      workspace_id, category, type, subject_type, subject_id, actor_id, link, data, dedupe_key
    )
    values (
      p_review.workspace_id,
      'workspace',
      'workspace.scan_review_assigned',
      'scan_review',
      p_review.id::text,
      p_actor,
      v_link,
      jsonb_strip_nulls(jsonb_build_object(
        'review_id', p_review.id,
        'repository_id', p_review.repository_id,
        'repository', v_repo_name,
        'number', p_review.pr_number
      )),
      format('scan-review-assignment:%s', event_id)
    )
    on conflict (type, dedupe_key) do nothing
    returning id into v_event_uuid;
  end if;

  -- Use the notifications feed and personal workspace preference in the assignment transaction.
  if p_review.assignee_id is not null and not exists (
    select 1 from public.user_notification_preferences
    where user_id = p_review.assignee_id and not workspace_enabled
  ) then
    insert into public.notifications (
      user_id, workspace_id, category, type, title, link, actor_id, data, dedupe_key, event_id
    )
    values (
      p_review.assignee_id, p_review.workspace_id, 'workspace', 'workspace.scan_review_assigned',
      'A security review was assigned to you',
      v_link, p_actor,
      jsonb_build_object('review_id', p_review.id),
      format('scan-review-assignment:%s', event_id),
      v_event_uuid
    );
  end if;
end;
$$;

revoke execute on function public.log_scan_review_assignment(public.scan_reviews, uuid, uuid, text)
  from public, anon, authenticated;

-- Fix links on previously stored review assignment notifications.
update public.notifications
set link = format('/%s/security-reviews/%s', workspace_id, data ->> 'review_id')
where type = 'workspace.scan_review_assigned'
  and workspace_id is not null
  and link = format('/%s', workspace_id)
  and jsonb_typeof(data -> 'review_id') = 'string'
  and (data ->> 'review_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

-- Remove the two notification rules that never sent anything. Saved choices for rules that stay
-- are left untouched.
delete from public.workspace_notification_rules
where event_type in ('workspace.pr_needs_attention', 'workspace.pr_opened');
