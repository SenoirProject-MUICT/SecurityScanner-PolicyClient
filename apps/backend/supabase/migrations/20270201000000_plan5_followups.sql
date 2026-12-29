-- KAN-153 (Plan 5 follow-up 6):
-- 1. 90-day retention for public.notification_events (matching public.notifications).
-- 2. Skip blocked-PR events when the pull request is already closed or merged.
-- 3. Allow joined emoji (U+200D between two emoji) in announcement headline, details, and
--    created_by_name while keeping bidi/control characters and U+200D in link_url blocked.
-- 4. Store selected workspace announcement channel_ids and enqueue/claim immediate delivery
--    for workspace.announcement without requiring workspace.announcement in enabled_events.

-- 1. 90-day retention for notification_events.
create function public.purge_expired_notification_events(batch_size integer default 5000)
returns integer
language sql
security definer
set search_path = ''
as $$
  with doomed as (
    select id from public.notification_events
    where occurred_at < now() - interval '90 days'
    order by occurred_at
    limit greatest(batch_size, 1)
    for update skip locked
  ), removed as (
    delete from public.notification_events ev using doomed d where ev.id = d.id returning 1
  )
  select count(*)::integer from removed;
$$;

revoke all on function public.purge_expired_notification_events(integer)
  from public, anon, authenticated;
grant execute on function public.purge_expired_notification_events(integer)
  to service_role;

-- 2. Skip blocked-PR alerts for closed or merged pull requests.
create or replace function public.claim_scan_blocked_event(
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

  -- Skip closed or merged pull requests (matches channel delivery and overdue review checks).
  if exists (
    select 1
    from public.merge_requests as mr
    where mr.repository_id = v_run.repository_id
      and mr.workspace_id = v_run.workspace_id
      and (
        (v_run.merge_request_id is not null and mr.id = v_run.merge_request_id)
        or mr.number = v_run.pr_number
      )
      and mr.state <> 'open'
  ) then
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

-- 3. Allow joined emoji (U+200D between two emoji) in announcement text columns.
-- link_url stays strict and continues to reject all U+200D.
alter table public.announcements drop constraint if exists announcements_headline_check;
alter table public.announcements add constraint announcements_headline_check check (
  char_length(headline) between 1 and 90
  and headline = btrim(headline)
  and headline !~ E'[\\x01-\\x1f\\x7f]'
  and headline !~ E'[\\u061c\\u200b\\u200c\\u200e\\u200f\\u202a-\\u202e\\u2060\\u2066-\\u2069\\ufeff]'
  and regexp_replace(
    headline,
    E'([\\u2600-\\u27bf\\u2b50-\\u2b55\\U0001f000-\\U0001faff]\\ufe0f?)\\u200d(?=[\\u2600-\\u27bf\\u2b50-\\u2b55\\U0001f000-\\U0001faff])',
    '',
    'g'
  ) !~ E'\\u200d'
);

alter table public.announcements drop constraint if exists announcements_details_check;
alter table public.announcements add constraint announcements_details_check check (
  char_length(details) <= 1000
  and details !~ E'[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]'
  and details !~ E'[\\u061c\\u200b\\u200c\\u200e\\u200f\\u202a-\\u202e\\u2060\\u2066-\\u2069\\ufeff]'
  and regexp_replace(
    details,
    E'([\\u2600-\\u27bf\\u2b50-\\u2b55\\U0001f000-\\U0001faff]\\ufe0f?)\\u200d(?=[\\u2600-\\u27bf\\u2b50-\\u2b55\\U0001f000-\\U0001faff])',
    '',
    'g'
  ) !~ E'\\u200d'
);

alter table public.announcements drop constraint if exists announcements_created_by_name_check;
alter table public.announcements add constraint announcements_created_by_name_check check (
  char_length(created_by_name) <= 120
  and created_by_name !~ E'[\\u061c\\u200b\\u200c\\u200e\\u200f\\u202a-\\u202e\\u2060\\u2066-\\u2069\\ufeff]'
  and regexp_replace(
    created_by_name,
    E'([\\u2600-\\u27bf\\u2b50-\\u2b55\\U0001f000-\\U0001faff]\\ufe0f?)\\u200d(?=[\\u2600-\\u27bf\\u2b50-\\u2b55\\U0001f000-\\U0001faff])',
    '',
    'g'
  ) !~ E'\\u200d'
);

-- 4. Store selected workspace announcement channel_ids and support immediate delivery to them.
alter table public.announcements
  add column channel_ids uuid[] not null default '{}'::uuid[];

alter table public.announcements
  add constraint announcements_channel_ids_check check (
    array_position(channel_ids, null) is null
    and coalesce(array_length(channel_ids, 1), 0) <= 10
    and (workspace_id is not null or coalesce(array_length(channel_ids, 1), 0) = 0)
  );

create or replace function public.enqueue_channel_deliveries(p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ev public.notification_events%rowtype;
  v_inserted integer := 0;
  v_count integer;
begin
  for v_ev in
    select ev.*
    from public.notification_events as ev
    where ev.occurred_at >= now() - interval '24 hours'
      and not exists (
        select 1 from public.notification_event_dispatches as d where d.event_id = ev.id
      )
    order by ev.occurred_at asc, ev.id asc
    limit least(greatest(coalesce(p_limit, 200), 1), 1000)
    for update skip locked
  loop
    if v_ev.type = 'app.announcement' and v_ev.workspace_id is null then
      insert into public.notification_channel_deliveries (
        channel_id, workspace_id, event_id, event_type, webhook_version, payload_data,
        occurred_at, is_announcement, available_at, next_attempt_at, expires_at
      )
      select
        c.id, c.workspace_id, v_ev.id, v_ev.type, c.webhook_version, coalesce(v_ev.data, '{}'::jsonb),
        v_ev.occurred_at, true, now(), now(), v_ev.occurred_at + interval '24 hours'
      from public.notification_channels as c
      where c.status = 'active'
        and not c.paused
        and v_ev.type = any(c.enabled_events)
      on conflict (channel_id, event_id) do nothing;
      get diagnostics v_count = row_count;
      v_inserted := v_inserted + v_count;
    elsif v_ev.type = 'workspace.announcement' and v_ev.workspace_id is not null then
      insert into public.notification_channel_deliveries (
        channel_id, workspace_id, event_id, event_type, webhook_version, payload_data,
        occurred_at, is_announcement, available_at, next_attempt_at, expires_at
      )
      select
        c.id, c.workspace_id, v_ev.id, v_ev.type, c.webhook_version, coalesce(v_ev.data, '{}'::jsonb),
        v_ev.occurred_at, true, now(), now(), v_ev.occurred_at + interval '24 hours'
      from public.announcements as a
      join public.notification_channels as c
        on c.workspace_id = a.workspace_id
       and c.id = any(a.channel_ids)
      where a.id::text = v_ev.data ->> 'announcement_id'
        and a.workspace_id = v_ev.workspace_id
        and a.ended_at is null
        and a.starts_at <= now()
        and a.ends_at > now()
        and a.version::text = coalesce(v_ev.data ->> 'announcement_version', '')
        and c.status = 'active'
        and not c.paused
      on conflict (channel_id, event_id) do nothing;
      get diagnostics v_count = row_count;
      v_inserted := v_inserted + v_count;
    elsif v_ev.workspace_id is not null then
      insert into public.notification_channel_deliveries (
        channel_id, workspace_id, event_id, event_type, webhook_version, payload_data,
        occurred_at, is_announcement, available_at, next_attempt_at, expires_at
      )
      select
        c.id, c.workspace_id, v_ev.id, v_ev.type, c.webhook_version, coalesce(v_ev.data, '{}'::jsonb),
        v_ev.occurred_at, false,
        greatest(now(), v_ev.occurred_at + interval '2 minutes'),
        greatest(now(), v_ev.occurred_at + interval '2 minutes'),
        v_ev.occurred_at + interval '24 hours'
      from public.notification_channels as c
      where c.workspace_id = v_ev.workspace_id
        and c.status = 'active'
        and not c.paused
        and v_ev.type = any(c.enabled_events)
      on conflict (channel_id, event_id) do nothing;
      get diagnostics v_count = row_count;
      v_inserted := v_inserted + v_count;
    end if;

    insert into public.notification_event_dispatches (event_id)
    values (v_ev.id)
    on conflict (event_id) do nothing;
  end loop;

  return v_inserted;
end;
$$;

revoke all on function public.enqueue_channel_deliveries(integer)
  from public, anon, authenticated;
grant execute on function public.enqueue_channel_deliveries(integer)
  to service_role;

create or replace function public.claim_channel_delivery_batch(p_lease_seconds integer default 60)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_channel public.notification_channels%rowtype;
  v_state public.notification_channel_delivery_state%rowtype;
  v_sent_last_hour integer;
  v_has_announcement boolean;
  v_has_deferred boolean;
  v_due_count integer;
  v_target_type text;
  v_mode text;
  v_ids uuid[];
  v_lease_token uuid := gen_random_uuid();
  v_group_id uuid := gen_random_uuid();
  v_items jsonb;
begin
  -- Expire stale or exhausted deliveries.
  update public.notification_channel_deliveries as d
  set state = 'failed',
      last_error_code = case when d.expires_at <= now() then 'expired' else 'attempts_exhausted' end,
      last_error_detail = case
        when d.expires_at <= now() then 'Message expired before it could be sent.'
        else 'Message could not be sent after repeated attempts.'
      end,
      lease_token = null,
      lease_expires_at = null,
      finished_at = now()
  where (
      (d.state = 'queued' and (d.expires_at <= now() or d.attempts >= d.max_attempts))
      or (d.state = 'sending' and d.lease_expires_at <= now()
          and (d.expires_at <= now() or d.attempts >= d.max_attempts))
    );

  -- Cancel deliveries for channels that are paused, broken, rotated, or unsubscribed.
  -- Workspace announcements are selected per announcement via channel_ids rather than enabled_events.
  update public.notification_channel_deliveries as d
  set state = 'cancelled',
      last_error_code = 'channel_disabled',
      last_error_detail = 'Channel was paused, changed, or turned off this message.',
      lease_token = null,
      lease_expires_at = null,
      finished_at = now()
  from public.notification_channels as c
  where d.channel_id = c.id
    and (
      d.state = 'queued'
      or (d.state = 'sending' and d.lease_expires_at <= now())
    )
    and (
      c.status <> 'active'
      or c.paused
      or c.webhook_version <> d.webhook_version
      or (
        d.event_type <> 'workspace.announcement'
        and not (d.event_type = any(c.enabled_events))
      )
    );

  -- Iterate eligible channels without a premature candidate limit so blocked channels
  -- (hourly cap or Retry-After) never starve later channels with due work or announcements.
  for v_channel in
    select c.*
    from public.notification_channels as c
    left join public.notification_channel_delivery_state as st
      on st.channel_id = c.id
    where c.status = 'active'
      and not c.paused
      and (
        st.channel_id is null
        or st.webhook_version <> c.webhook_version
        or st.next_allowed_at <= now()
      )
      and exists (
        select 1
        from public.notification_channel_deliveries as d
        where d.channel_id = c.id
          and d.webhook_version = c.webhook_version
          and (
            (d.state = 'queued' and d.available_at <= now() and d.next_attempt_at <= now())
            or (d.state = 'sending' and d.lease_expires_at <= now())
          )
      )
      and (
        exists (
          select 1
          from public.notification_channel_deliveries as d
          where d.channel_id = c.id
            and d.webhook_version = c.webhook_version
            and d.is_announcement
            and (
              (d.state = 'queued' and d.available_at <= now() and d.next_attempt_at <= now())
              or (d.state = 'sending' and d.lease_expires_at <= now())
            )
        )
        or (
          select count(distinct d2.delivery_group_id)
          from public.notification_channel_deliveries as d2
          where d2.channel_id = c.id
            and d2.state = 'sent'
            and not d2.is_announcement
            and d2.sent_at > now() - interval '1 hour'
        ) < 10
        or exists (
          select 1
          from public.notification_channel_deliveries as d3
          where d3.channel_id = c.id
            and d3.webhook_version = c.webhook_version
            and not d3.is_announcement
            and d3.state = 'queued'
            and d3.available_at <= now()
            and d3.next_attempt_at <= now()
            and not d3.deferred_by_cap
        )
      )
    order by c.id asc
  loop
    insert into public.notification_channel_delivery_state (channel_id, webhook_version)
    values (v_channel.id, v_channel.webhook_version)
    on conflict (channel_id) do nothing;

    select * into v_state
    from public.notification_channel_delivery_state as s
    where s.channel_id = v_channel.id
    for update skip locked;
    if not found then
      continue;
    end if;

    -- Reset failure/pacing tracking if the owner replaced the webhook address.
    if v_state.webhook_version <> v_channel.webhook_version then
      update public.notification_channel_delivery_state
      set webhook_version = v_channel.webhook_version,
          failing_since = null,
          next_allowed_at = now(),
          updated_at = now()
      where channel_id = v_channel.id
      returning * into v_state;
    end if;

    if v_state.next_allowed_at > now() then
      continue;
    end if;

    -- Announcements go out immediately and do not count toward the 10 messages/hour limit.
    select exists (
      select 1
      from public.notification_channel_deliveries as d
      where d.channel_id = v_channel.id
        and d.webhook_version = v_channel.webhook_version
        and d.is_announcement
        and (
          (d.state = 'queued' and d.available_at <= now() and d.next_attempt_at <= now())
          or (d.state = 'sending' and d.lease_expires_at <= now())
        )
    ) into v_has_announcement;

    if v_has_announcement then
      select array_agg(sub.id) into v_ids
      from (
        select d.id
        from public.notification_channel_deliveries as d
        where d.channel_id = v_channel.id
          and d.webhook_version = v_channel.webhook_version
          and d.is_announcement
          and (
            (d.state = 'queued' and d.available_at <= now() and d.next_attempt_at <= now())
            or (d.state = 'sending' and d.lease_expires_at <= now())
          )
        order by d.occurred_at asc, d.id asc
        limit 1
        for update skip locked
      ) as sub;
      v_mode := 'single';
    else
      select count(distinct d.delivery_group_id)::integer into v_sent_last_hour
      from public.notification_channel_deliveries as d
      where d.channel_id = v_channel.id
        and d.state = 'sent'
        and not d.is_announcement
        and d.sent_at > now() - interval '1 hour';

      if coalesce(v_sent_last_hour, 0) >= 10 then
        -- Explicitly mark waiting rows as deferred by the hourly cap so they arrive as a summary.
        update public.notification_channel_deliveries as d
        set deferred_by_cap = true
        where d.channel_id = v_channel.id
          and d.webhook_version = v_channel.webhook_version
          and not d.is_announcement
          and d.state = 'queued'
          and d.available_at <= now()
          and d.next_attempt_at <= now()
          and not d.deferred_by_cap;
        continue;
      end if;

      select
        count(*)::integer,
        bool_or(d.deferred_by_cap)
      into v_due_count, v_has_deferred
      from public.notification_channel_deliveries as d
      where d.channel_id = v_channel.id
        and d.webhook_version = v_channel.webhook_version
        and not d.is_announcement
        and (
          (d.state = 'queued' and d.available_at <= now() and d.next_attempt_at <= now())
          or (d.state = 'sending' and d.lease_expires_at <= now())
        );

      if coalesce(v_due_count, 0) = 0 then
        continue;
      end if;

      -- Only use overflow summary mode for rows actually deferred by the 10 messages/hour cap.
      -- Unflagged fresh rows stay queued for normal single/group delivery with full details.
      if coalesce(v_has_deferred, false) then
        select array_agg(sub.id) into v_ids
        from (
          select d.id
          from public.notification_channel_deliveries as d
          where d.channel_id = v_channel.id
            and d.webhook_version = v_channel.webhook_version
            and not d.is_announcement
            and d.deferred_by_cap
            and (
              (d.state = 'queued' and d.available_at <= now() and d.next_attempt_at <= now())
              or (d.state = 'sending' and d.lease_expires_at <= now())
            )
          order by d.occurred_at asc, d.id asc
          limit 50
          for update skip locked
        ) as sub;
        v_mode := 'summary';
      else
        select d.event_type into v_target_type
        from public.notification_channel_deliveries as d
        where d.channel_id = v_channel.id
          and d.webhook_version = v_channel.webhook_version
          and not d.is_announcement
          and not d.deferred_by_cap
          and (
            (d.state = 'queued' and d.available_at <= now() and d.next_attempt_at <= now())
            or (d.state = 'sending' and d.lease_expires_at <= now())
          )
        order by d.occurred_at asc, d.id asc
        limit 1;

        select array_agg(sub.id) into v_ids
        from (
          select d.id
          from public.notification_channel_deliveries as d
          where d.channel_id = v_channel.id
            and d.webhook_version = v_channel.webhook_version
            and not d.is_announcement
            and not d.deferred_by_cap
            and d.event_type = v_target_type
            and (
              (d.state = 'queued' and d.available_at <= now() and d.next_attempt_at <= now())
              or (d.state = 'sending' and d.lease_expires_at <= now())
            )
          order by d.occurred_at asc, d.id asc
          limit 50
          for update skip locked
        ) as sub;
        v_mode := case when coalesce(array_length(v_ids, 1), 0) > 1 then 'group' else 'single' end;
      end if;
    end if;

    if v_ids is null or coalesce(array_length(v_ids, 1), 0) = 0 then
      continue;
    end if;

    update public.notification_channel_deliveries as d
    set state = 'sending',
        attempts = d.attempts + 1,
        lease_token = v_lease_token,
        lease_expires_at = now() + make_interval(secs => greatest(coalesce(p_lease_seconds, 60), 10)),
        delivery_group_id = v_group_id
    where d.id = any(v_ids);

    select jsonb_agg(
      jsonb_build_object(
        'id', d.id,
        'event_id', d.event_id,
        'event_type', d.event_type,
        'payload_data', d.payload_data,
        'occurred_at', d.occurred_at,
        'attempts', d.attempts,
        'max_attempts', d.max_attempts,
        'is_announcement', d.is_announcement
      )
      order by d.occurred_at asc, d.id asc
    ) into v_items
    from public.notification_channel_deliveries as d
    where d.id = any(v_ids);

    return jsonb_build_object(
      'channel', jsonb_build_object(
        'id', v_channel.id,
        'workspace_id', v_channel.workspace_id,
        'provider', v_channel.provider,
        'label', v_channel.label,
        'hide_names', v_channel.hide_names,
        'webhook_version', v_channel.webhook_version
      ),
      'mode', v_mode,
      'lease_token', v_lease_token,
      'delivery_group_id', v_group_id,
      'items', coalesce(v_items, '[]'::jsonb)
    );
  end loop;

  return null;
end;
$$;

revoke all on function public.claim_channel_delivery_batch(integer)
  from public, anon, authenticated;
grant execute on function public.claim_channel_delivery_batch(integer)
  to service_role;
