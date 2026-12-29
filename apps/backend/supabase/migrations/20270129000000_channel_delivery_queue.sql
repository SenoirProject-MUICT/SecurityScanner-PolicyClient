-- KAN-143 (B4): Delivery queue, pacing/failure state, and dispatch tracking for Slack, Discord,
-- and scheduled announcements.
--
-- Builds additively on 20270128000000_notification_channels.sql (origin/main). Does not alter any
-- earlier tables, triggers, or audit functions.
-- - public.notification_event_dispatches: idempotent fan-out marker per neutral event.
-- - public.announcement_dispatches: idempotent start-time dispatch marker per (announcement, version).
-- - public.notification_channel_delivery_state: per-channel spacing (1/sec, Retry-After) and
--   24-hour consecutive failure tracking.
-- - public.notification_channel_deliveries: leased delivery queue with grouping, hourly cap,
--   bounded retries, safe redacted error fields (no URLs/secrets), and 30-day retention.
-- All tables are server-only (RLS enabled, no public/anon/authenticated access).

create table public.notification_event_dispatches (
  event_id uuid primary key references public.notification_events(id) on delete cascade,
  dispatched_at timestamptz not null default now()
);

create index notification_event_dispatches_time_idx
  on public.notification_event_dispatches (dispatched_at);

create table public.announcement_dispatches (
  announcement_id uuid not null references public.announcements(id) on delete cascade,
  version integer not null check (version >= 1),
  state text not null default 'dispatching' check (state in ('dispatching', 'completed')),
  lease_token uuid,
  lease_expires_at timestamptz,
  dispatched_at timestamptz,
  primary key (announcement_id, version)
);

create index announcement_dispatches_lease_idx
  on public.announcement_dispatches (lease_expires_at)
  where state = 'dispatching';

create table public.notification_channel_delivery_state (
  channel_id uuid primary key references public.notification_channels(id) on delete cascade,
  webhook_version integer not null check (webhook_version >= 1),
  last_attempt_at timestamptz,
  next_allowed_at timestamptz not null default now(),
  failing_since timestamptz,
  updated_at timestamptz not null default now()
);

create table public.notification_channel_deliveries (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.notification_channels(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  event_id uuid not null references public.notification_events(id) on delete cascade,
  event_type text not null,
  webhook_version integer not null check (webhook_version >= 1),
  payload_data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(payload_data) = 'object' and octet_length(payload_data::text) <= 4096),
  occurred_at timestamptz not null,
  state text not null default 'queued'
    check (state in ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  is_announcement boolean not null default false,
  deferred_by_cap boolean not null default false,
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 6 check (max_attempts between 1 and 10),
  available_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  expires_at timestamptz not null,
  lease_token uuid,
  lease_expires_at timestamptz,
  delivery_group_id uuid,
  last_error_code text check (last_error_code is null or char_length(last_error_code) <= 40),
  last_error_detail text check (last_error_detail is null or char_length(last_error_detail) <= 160),
  sent_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  constraint notification_channel_deliveries_unique unique (channel_id, event_id)
);

create index ncd_due_idx
  on public.notification_channel_deliveries (channel_id, available_at, next_attempt_at, occurred_at)
  where state = 'queued';
create index ncd_leased_idx
  on public.notification_channel_deliveries (lease_expires_at)
  where state = 'sending';
create index ncd_hourly_idx
  on public.notification_channel_deliveries (channel_id, sent_at)
  where state = 'sent' and not is_announcement;
create index ncd_finished_idx
  on public.notification_channel_deliveries (finished_at)
  where finished_at is not null;

alter table public.notification_event_dispatches enable row level security;
revoke all on table public.notification_event_dispatches
  from public, anon, authenticated, service_role;
grant select, insert, delete on table public.notification_event_dispatches to service_role;

alter table public.announcement_dispatches enable row level security;
revoke all on table public.announcement_dispatches
  from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.announcement_dispatches to service_role;

alter table public.notification_channel_delivery_state enable row level security;
revoke all on table public.notification_channel_delivery_state
  from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.notification_channel_delivery_state to service_role;

alter table public.notification_channel_deliveries enable row level security;
revoke all on table public.notification_channel_deliveries
  from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.notification_channel_deliveries to service_role;

-- Idempotently fan out recent neutral events to active, unpaused channels that opted into the type.
-- Events older than 24 hours are never enqueued. Paused or broken channels skip events permanently.
create function public.enqueue_channel_deliveries(p_limit integer default 200)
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

-- Atomically claim one channel's next batch of due deliveries under a lease.
-- Enforces:
--   * expiry after 24 hours and bounded retries
--   * immediate cancellation when paused, broken, webhook replaced, or event toggled off
--   * per-channel spacing (1/sec + Retry-After) via notification_channel_delivery_state
--   * announcements bypass the 10 messages/hour cap
--   * non-announcement grouping within the 2-minute window, and summary mode when overflowing
create function public.claim_channel_delivery_batch(p_lease_seconds integer default 60)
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
      or not (d.event_type = any(c.enabled_events))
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

-- Cancel specific leased items found stale during pre-send rechecks.
create function public.cancel_channel_delivery_items(
  p_delivery_ids uuid[],
  p_lease_token uuid,
  p_reason text default 'no_longer_relevant'
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.notification_channel_deliveries
  set state = 'cancelled',
      last_error_code = left(coalesce(p_reason, 'no_longer_relevant'), 40),
      last_error_detail = 'Skipped because this item is no longer active.',
      lease_token = null,
      lease_expires_at = null,
      finished_at = now()
  where id = any(p_delivery_ids)
    and state = 'sending'
    and lease_token = p_lease_token;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Record the outcome of one leased delivery batch, enforce Retry-After pacing, auto-pause
-- broken channels (permanent error or 24h continuous outage), and guard against webhook rotation.
create function public.finish_channel_delivery_batch(
  p_delivery_ids uuid[],
  p_channel_id uuid,
  p_webhook_version integer,
  p_lease_token uuid,
  p_outcome text,
  p_error_code text default null,
  p_error_detail text default null,
  p_delay_seconds integer default 0,
  p_retry_after_seconds integer default 1
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_code text := left(nullif(p_error_code, ''), 40);
  v_detail text := left(nullif(p_error_detail, ''), 160);
  v_locked integer;
  v_failing_since timestamptz;
  v_became_broken boolean := false;
  v_spacing integer := greatest(1, least(coalesce(p_retry_after_seconds, 1), 3600));
  v_delay integer := greatest(0, least(coalesce(p_delay_seconds, 0), 3600));
  v_outage_reason text := 'No messages got through for 24 hours. Check this channel and try again.';
begin
  perform 1
  from public.notification_channel_deliveries
  where id = any(p_delivery_ids)
    and state = 'sending'
    and lease_token = p_lease_token
  for update;
  get diagnostics v_locked = row_count;

  if v_locked = 0 then
    return jsonb_build_object('result', 'lost', 'became_broken', false);
  end if;

  if p_outcome = 'cancelled' then
    update public.notification_channel_deliveries
    set state = 'cancelled',
        last_error_code = coalesce(v_code, 'no_longer_relevant'),
        last_error_detail = coalesce(v_detail, 'Skipped because this item is no longer active.'),
        lease_token = null,
        lease_expires_at = null,
        finished_at = now()
    where id = any(p_delivery_ids)
      and state = 'sending'
      and lease_token = p_lease_token;
    return jsonb_build_object('result', 'cancelled', 'became_broken', false);
  end if;

  insert into public.notification_channel_delivery_state (channel_id, webhook_version)
  values (p_channel_id, p_webhook_version)
  on conflict (channel_id) do nothing;

  if p_outcome = 'sent' then
    update public.notification_channel_deliveries
    set state = 'sent',
        sent_at = now(),
        finished_at = now(),
        last_error_code = null,
        last_error_detail = null,
        lease_token = null,
        lease_expires_at = null
    where id = any(p_delivery_ids)
      and state = 'sending'
      and lease_token = p_lease_token;

    update public.notification_channel_delivery_state
    set last_attempt_at = now(),
        next_allowed_at = now() + make_interval(secs => 1),
        failing_since = null,
        updated_at = now()
    where channel_id = p_channel_id
      and webhook_version = p_webhook_version;

    update public.notification_channels
    set last_delivery_at = now(),
        last_delivery_status = 'sent',
        last_delivery_error = null
    where id = p_channel_id
      and webhook_version = p_webhook_version;

    return jsonb_build_object('result', 'sent', 'became_broken', false);
  end if;

  if p_outcome = 'permanent_failure' then
    update public.notification_channel_deliveries
    set state = 'failed',
        last_error_code = v_code,
        last_error_detail = v_detail,
        lease_token = null,
        lease_expires_at = null,
        finished_at = now()
    where id = any(p_delivery_ids)
      and state = 'sending'
      and lease_token = p_lease_token;

    update public.notification_channel_delivery_state
    set last_attempt_at = now(),
        next_allowed_at = now() + make_interval(secs => v_spacing),
        failing_since = coalesce(failing_since, now()),
        updated_at = now()
    where channel_id = p_channel_id
      and webhook_version = p_webhook_version;

    update public.notification_channels
    set status = 'broken',
        broken_reason = coalesce(v_detail, 'This webhook address stopped working.'),
        broken_at = coalesce(broken_at, now()),
        last_delivery_at = now(),
        last_delivery_status = 'failed',
        last_delivery_error = coalesce(v_detail, 'This webhook address stopped working.')
    where id = p_channel_id
      and webhook_version = p_webhook_version
      and status = 'active';
    v_became_broken := found;

    update public.notification_channel_deliveries
    set state = 'cancelled',
        last_error_code = 'channel_broken',
        last_error_detail = 'Channel stopped working before this message could be sent.',
        finished_at = now()
    where channel_id = p_channel_id
      and webhook_version = p_webhook_version
      and state = 'queued';

    return jsonb_build_object('result', 'failed', 'became_broken', v_became_broken);
  end if;

  -- Temporary failure ('retry'): track continuous failure window for 24-hour outage rule.
  update public.notification_channel_delivery_state
  set last_attempt_at = now(),
      next_allowed_at = now() + make_interval(secs => greatest(v_spacing, 1)),
      failing_since = coalesce(failing_since, now()),
      updated_at = now()
  where channel_id = p_channel_id
    and webhook_version = p_webhook_version
  returning failing_since into v_failing_since;

  if v_failing_since is not null and v_failing_since <= now() - interval '24 hours' then
    update public.notification_channel_deliveries
    set state = 'failed',
        last_error_code = coalesce(v_code, 'channel_outage'),
        last_error_detail = v_outage_reason,
        lease_token = null,
        lease_expires_at = null,
        finished_at = now()
    where id = any(p_delivery_ids)
      and state = 'sending'
      and lease_token = p_lease_token;

    update public.notification_channels
    set status = 'broken',
        broken_reason = v_outage_reason,
        broken_at = coalesce(broken_at, now()),
        last_delivery_at = now(),
        last_delivery_status = 'failed',
        last_delivery_error = v_outage_reason
    where id = p_channel_id
      and webhook_version = p_webhook_version
      and status = 'active';
    v_became_broken := found;

    update public.notification_channel_deliveries
    set state = 'cancelled',
        last_error_code = 'channel_broken',
        last_error_detail = 'Channel stopped working before this message could be sent.',
        finished_at = now()
    where channel_id = p_channel_id
      and webhook_version = p_webhook_version
      and state = 'queued';

    return jsonb_build_object('result', 'failed', 'became_broken', v_became_broken);
  end if;

  -- Re-queue eligible items; close any that exhausted attempts or expired.
  update public.notification_channel_deliveries
  set state = case
        when attempts < max_attempts and now() + make_interval(secs => v_delay) < expires_at
          then 'queued'
        else 'failed'
      end,
      next_attempt_at = now() + make_interval(secs => greatest(v_delay, v_spacing)),
      last_error_code = v_code,
      last_error_detail = v_detail,
      lease_token = null,
      lease_expires_at = null,
      finished_at = case
        when attempts < max_attempts and now() + make_interval(secs => v_delay) < expires_at
          then null
        else now()
      end
  where id = any(p_delivery_ids)
    and state = 'sending'
    and lease_token = p_lease_token;

  update public.notification_channels
  set last_delivery_at = now(),
      last_delivery_status = 'failed',
      last_delivery_error = v_detail
  where id = p_channel_id
    and webhook_version = p_webhook_version;

  return jsonb_build_object('result', 'queued', 'became_broken', false);
end;
$$;

-- Fetch current channel settings together with the encrypted webhook URL bound to the
-- claimed webhook_version. Returns null if paused, broken, disconnected, or rotated.
create function public.get_channel_delivery_target(
  p_channel_id uuid,
  p_expected_webhook_version integer
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id,
    'status', c.status,
    'paused', c.paused,
    'webhook_version', c.webhook_version,
    'hide_names', c.hide_names,
    'enabled_events', to_jsonb(c.enabled_events),
    'webhook_url_ciphertext', s.webhook_url_ciphertext
  )
  from public.notification_channels as c
  left join public.notification_channel_secrets as s
    on s.channel_id = c.id
  where c.id = p_channel_id
    and c.webhook_version = p_expected_webhook_version
    and c.status = 'active'
    and not c.paused;
$$;

-- List active announcements whose current version has not completed dispatch and is not actively
-- leased by another worker. Filtering happens before LIMIT so older rows never starve newer ones.
create function public.list_due_announcements(
  p_now timestamptz,
  p_limit integer default 100
)
returns setof public.announcements
language sql
stable
security invoker
set search_path = ''
as $$
  select a.*
  from public.announcements as a
  where a.ended_at is null
    and a.starts_at <= p_now
    and a.ends_at > p_now
    and not exists (
      select 1
      from public.announcement_dispatches as d
      where d.announcement_id = a.id
        and d.version = a.version
        and (
          d.state = 'completed'
          or (d.state = 'dispatching' and d.lease_expires_at > p_now)
        )
    )
  order by a.starts_at asc, a.id asc
  limit least(greatest(coalesce(p_limit, 100), 1), 500);
$$;

-- Atomically verify the live announcement version & active window and claim an expiring lease.
-- Returns null if deleted, ended, rescheduled, expired, version changed, completed, or leased.
create function public.claim_announcement_dispatch(
  p_announcement_id uuid,
  p_version integer,
  p_lease_seconds integer default 300
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_row public.announcements%rowtype;
  v_token uuid := gen_random_uuid();
  v_claimed uuid;
begin
  select * into v_row
  from public.announcements
  where id = p_announcement_id
    and version = p_version
    and ended_at is null
    and starts_at <= v_now
    and ends_at > v_now
  for share;
  if not found then
    return null;
  end if;

  insert into public.announcement_dispatches (
    announcement_id, version, state, lease_token, lease_expires_at
  )
  values (
    p_announcement_id,
    p_version,
    'dispatching',
    v_token,
    v_now + make_interval(secs => greatest(coalesce(p_lease_seconds, 300), 30))
  )
  on conflict (announcement_id, version) do update
    set lease_token = excluded.lease_token,
        lease_expires_at = excluded.lease_expires_at
    where announcement_dispatches.state = 'dispatching'
      and announcement_dispatches.lease_expires_at <= v_now
  returning lease_token into v_claimed;
  if v_claimed is null then
    return null;
  end if;

  return jsonb_build_object(
    'lease_token', v_claimed,
    'announcement', to_jsonb(v_row),
    'now', v_now
  );
end;
$$;

-- Mark an announcement version dispatch complete only while holding its lease.
create function public.complete_announcement_dispatch(
  p_announcement_id uuid,
  p_version integer,
  p_lease_token uuid
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.announcement_dispatches
  set state = 'completed',
      lease_token = null,
      lease_expires_at = null,
      dispatched_at = now()
  where announcement_id = p_announcement_id
    and version = p_version
    and state = 'dispatching'
    and lease_token = p_lease_token;
  return found;
end;
$$;

-- Release a failed dispatch lease so the next run retries it cleanly.
create function public.release_announcement_dispatch(
  p_announcement_id uuid,
  p_version integer,
  p_lease_token uuid
)
returns void
language sql
security invoker
set search_path = ''
as $$
  delete from public.announcement_dispatches
  where announcement_id = p_announcement_id
    and version = p_version
    and state = 'dispatching'
    and lease_token = p_lease_token;
$$;

-- Open scan reviews that have waited past p_cutoff on linked repositories with open PRs,
-- and have not yet received a workspace.scan_review_overdue event.
create function public.list_overdue_scan_reviews(
  p_cutoff timestamptz,
  p_limit integer default 200
)
returns table (
  id uuid,
  workspace_id uuid,
  repository_id uuid,
  repository text,
  pr_number integer,
  assignee_id uuid,
  created_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    sr.id,
    sr.workspace_id,
    sr.repository_id,
    repo.full_name as repository,
    sr.pr_number,
    sr.assignee_id,
    sr.created_at
  from public.scan_reviews as sr
  join public.repositories as repo
    on repo.id = sr.repository_id
   and repo.workspace_id = sr.workspace_id
  left join public.merge_requests as mr
    on mr.repository_id = sr.repository_id
   and mr.number = sr.pr_number
  where sr.decision is null
    and sr.superseded_at is null
    and sr.created_at <= p_cutoff
    and repo.is_linked
    and repo.connection_id is not null
    and (mr.id is null or mr.state = 'open')
    and not exists (
      select 1
      from public.notification_events as ev
      where ev.type = 'workspace.scan_review_overdue'
        and ev.dedupe_key = 'scan-review-overdue:' || sr.id::text
    )
  order by sr.created_at asc, sr.id asc
  limit least(greatest(coalesce(p_limit, 200), 1), 1000);
$$;

-- Atomically record the neutral overdue-review event and the assignee's personal bell notice
-- in one transaction so a worker crash or transient error can never drop the bell reminder.
create function public.claim_overdue_scan_review_reminder(p_review_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_review record;
  v_dedupe text;
  v_link text;
  v_title text;
  v_data jsonb;
  v_event_id uuid;
begin
  select
    sr.id,
    sr.workspace_id,
    sr.repository_id,
    sr.pr_number,
    sr.assignee_id,
    repo.full_name as repository
  into v_review
  from public.scan_reviews as sr
  join public.repositories as repo
    on repo.id = sr.repository_id
   and repo.workspace_id = sr.workspace_id
  left join public.merge_requests as mr
    on mr.repository_id = sr.repository_id
   and mr.number = sr.pr_number
  where sr.id = p_review_id
    and sr.decision is null
    and sr.superseded_at is null
    and sr.created_at <= now() - interval '24 hours'
    and repo.is_linked
    and repo.connection_id is not null
    and (mr.id is null or mr.state = 'open')
  for share of sr;

  if not found then
    return null;
  end if;

  v_dedupe := 'scan-review-overdue:' || v_review.id::text;
  v_link := format('/%s/security-reviews/%s', v_review.workspace_id, v_review.id);
  v_data := jsonb_strip_nulls(jsonb_build_object(
    'review_id', v_review.id,
    'repository_id', v_review.repository_id,
    'repository', v_review.repository,
    'number', v_review.pr_number
  ));

  insert into public.notification_events (
    workspace_id, category, type, subject_type, subject_id, link, data, dedupe_key
  )
  values (
    v_review.workspace_id,
    'workspace',
    'workspace.scan_review_overdue',
    'scan_review',
    v_review.id::text,
    v_link,
    v_data,
    v_dedupe
  )
  on conflict (type, dedupe_key) do nothing
  returning id into v_event_id;

  if v_event_id is null then
    return null;
  end if;

  if v_review.assignee_id is not null and not exists (
    select 1 from public.user_notification_preferences
    where user_id = v_review.assignee_id and not workspace_enabled
  ) then
    v_title := left(
      case
        when v_review.pr_number is not null then
          format('Still waiting for your review: #%s in %s', v_review.pr_number, v_review.repository)
        else
          format('Still waiting for your review in %s', v_review.repository)
      end,
      140
    );
    insert into public.notifications (
      user_id, workspace_id, category, type, title, link, data, dedupe_key, event_id
    )
    values (
      v_review.assignee_id,
      v_review.workspace_id,
      'workspace',
      'workspace.scan_review_overdue',
      v_title,
      v_link,
      v_data,
      v_dedupe,
      v_event_id
    )
    on conflict (user_id, dedupe_key) do nothing;
  end if;

  return v_event_id;
end;
$$;

-- Keep finished delivery rows and dispatch markers for 30 days.
create function public.purge_channel_deliveries()
returns void
language sql
security invoker
set search_path = ''
as $$
  delete from public.notification_channel_deliveries
  where finished_at is not null and finished_at < now() - interval '30 days';
  delete from public.notification_event_dispatches
  where dispatched_at < now() - interval '30 days';
$$;

revoke all on function
  public.enqueue_channel_deliveries(integer),
  public.claim_channel_delivery_batch(integer),
  public.get_channel_delivery_target(uuid, integer),
  public.cancel_channel_delivery_items(uuid[], uuid, text),
  public.finish_channel_delivery_batch(uuid[], uuid, integer, uuid, text, text, text, integer, integer),
  public.list_due_announcements(timestamptz, integer),
  public.claim_announcement_dispatch(uuid, integer, integer),
  public.complete_announcement_dispatch(uuid, integer, uuid),
  public.release_announcement_dispatch(uuid, integer, uuid),
  public.list_overdue_scan_reviews(timestamptz, integer),
  public.claim_overdue_scan_review_reminder(uuid),
  public.purge_channel_deliveries()
from public, anon, authenticated;

grant execute on function
  public.enqueue_channel_deliveries(integer),
  public.claim_channel_delivery_batch(integer),
  public.get_channel_delivery_target(uuid, integer),
  public.cancel_channel_delivery_items(uuid[], uuid, text),
  public.finish_channel_delivery_batch(uuid[], uuid, integer, uuid, text, text, text, integer, integer),
  public.list_due_announcements(timestamptz, integer),
  public.claim_announcement_dispatch(uuid, integer, integer),
  public.complete_announcement_dispatch(uuid, integer, uuid),
  public.release_announcement_dispatch(uuid, integer, uuid),
  public.list_overdue_scan_reviews(timestamptz, integer),
  public.claim_overdue_scan_review_reminder(uuid),
  public.purge_channel_deliveries()
to service_role;
