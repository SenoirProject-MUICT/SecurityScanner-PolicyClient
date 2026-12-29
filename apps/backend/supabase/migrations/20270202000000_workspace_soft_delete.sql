-- KAN-156 (Plan 6 Account safety, KAN-63 Slice 1):
-- 30-day deleted workspace soft-delete, restore, and permanent purge lifecycle.
--
-- Adds lifecycle columns and indexes to public.workspaces, enforces active-workspace checks in
-- RLS / API key lookup / search / notification delivery / reminder queues, keeps locked audit
-- history across soft-delete/restore/purge without duplicate workspace.deleted entries, and adds
-- atomic service-only RPCs plus public.workspace_purge_jobs for retryable storage cleanup.

-- 1) Workspace lifecycle columns, consistency constraint, and indexes ---------------------------

alter table public.workspaces
  add column lifecycle_state text not null default 'active'
    check (lifecycle_state in ('active', 'deleted', 'purging')),
  add column deleted_at timestamptz,
  add column purge_after timestamptz,
  add column deleted_by uuid references auth.users(id) on delete set null,
  add column lifecycle_revision integer not null default 1
    check (lifecycle_revision >= 1);

alter table public.workspaces
  add constraint workspaces_lifecycle_consistency_check check (
    (lifecycle_state = 'active' and deleted_at is null and purge_after is null and deleted_by is null)
    or (
      lifecycle_state in ('deleted', 'purging')
      and deleted_at is not null
      and purge_after is not null
      and purge_after >= deleted_at
    )
  );

create index workspaces_deleted_purge_after_idx
  on public.workspaces (purge_after, id)
  where lifecycle_state = 'deleted';

create index workspaces_purging_idx
  on public.workspaces (id)
  where lifecycle_state = 'purging';

-- Retained GitHub connections stay paused across soft-delete and restore until the owner
-- explicitly verifies and syncs them again.
alter table public.repository_connections
  add column paused_at timestamptz;

-- 2) Shared active-workspace helpers (no RLS recursion, no UUID existence oracle) ----------------

-- Service-role only helper for RPCs and trusted backend guards.
create function public.is_workspace_active(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspaces
    where id = p_workspace_id
      and lifecycle_state = 'active'
      and deleted_at is null
  );
$$;

revoke all on function public.is_workspace_active(uuid) from public, anon, authenticated;
grant execute on function public.is_workspace_active(uuid) to service_role;

-- Checks only the caller's own active membership on an active workspace (safe for RLS policies).
create function public.is_active_workspace_member(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspaces as w
    join public.workspace_memberships as m
      on m.workspace_id = w.id
    where w.id = p_workspace_id
      and w.lifecycle_state = 'active'
      and w.deleted_at is null
      and m.user_id = (select auth.uid())
      and m.status = 'active'
  );
$$;

revoke all on function public.is_active_workspace_member(uuid) from public, anon;
grant execute on function public.is_active_workspace_member(uuid) to authenticated, service_role;

-- 3) RLS policies: hide deleted and purging workspaces from authenticated reads ------------------

drop policy if exists "Workspace members can read their workspace" on public.workspaces;
create policy "Workspace members can read their workspace" on public.workspaces
  for select to authenticated using (
    lifecycle_state = 'active'
    and deleted_at is null
    and exists (
      select 1 from public.workspace_memberships membership
      where membership.workspace_id = public.workspaces.id
        and membership.user_id = (select auth.uid())
        and membership.status = 'active'
    )
  );

drop policy if exists "Users can read their own workspace memberships" on public.workspace_memberships;
create policy "Users can read their own workspace memberships" on public.workspace_memberships
  for select to authenticated using (
    user_id = (select auth.uid())
    and public.is_active_workspace_member(workspace_id)
  );

drop policy if exists notifications_select_own on public.notifications;
create policy notifications_select_own on public.notifications
  for select to authenticated using (
    user_id = (select auth.uid())
    and (workspace_id is null or public.is_active_workspace_member(workspace_id))
  );

drop policy if exists notifications_update_own on public.notifications;
create policy notifications_update_own on public.notifications
  for update to authenticated
  using (
    user_id = (select auth.uid())
    and (workspace_id is null or public.is_active_workspace_member(workspace_id))
  )
  with check (
    user_id = (select auth.uid())
    and (workspace_id is null or public.is_active_workspace_member(workspace_id))
  );

-- 4) Fence API key lookup and search RPCs to active workspaces -----------------------------------

create or replace function public.find_api_key(p_key_hash text)
returns setof public.api_keys
language sql
stable
security definer
set search_path = ''
rows 1
as $$
  select k.*
  from public.api_keys as k
  join public.workspaces as w
    on w.id = k.workspace_id
  where k.key_hash = p_key_hash
    and w.lifecycle_state = 'active'
    and w.deleted_at is null;
$$;

revoke all on function public.find_api_key(text) from public, anon, authenticated;
grant execute on function public.find_api_key(text) to service_role;

create or replace function public.search_workspace(
  p_workspace_id uuid,
  p_include_reviews boolean default false,
  p_pr_number integer default null,
  p_text text default null,
  p_limit integer default 5
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 5), 25));
  v_escaped text := case
    when p_text is null or p_text = '' then null
    else replace(replace(replace(p_text, '\', '\\'), '%', '\%'), '_', '\_')
  end;
  v_like text := case when v_escaped is null then null else '%' || v_escaped || '%' end;
  v_prefix text := case when v_escaped is null then null else v_escaped || '%' end;
  v_lower text := case when p_text is null or p_text = '' then null else lower(p_text) end;
  v_pull_requests jsonb := '[]'::jsonb;
  v_reviews jsonb := '[]'::jsonb;
begin
  if p_workspace_id is null
    or (p_pr_number is null and v_like is null)
    or not public.is_workspace_active(p_workspace_id)
  then
    return jsonb_build_object('pull_requests', v_pull_requests, 'reviews', v_reviews);
  end if;

  select coalesce(jsonb_agg(item order by item_rank, item_updated_at desc, item_id desc), '[]'::jsonb)
  into v_pull_requests
  from (
    select
      jsonb_build_object(
        'id', pr.id,
        'repository_id', pr.repository_id,
        'repository_full_name', coalesce(repo.full_name, ''),
        'number', pr.number,
        'title', pr.title,
        'state', pr.state,
        'is_draft', pr.is_draft,
        'updated_at', pr.provider_updated_at
      ) as item,
      case
        when p_pr_number is not null and pr.number = p_pr_number then 0
        when v_lower is not null and lower(pr.title) = v_lower then 1
        when v_prefix is not null and pr.title ilike v_prefix escape '\' then 2
        else 3
      end as item_rank,
      pr.provider_updated_at as item_updated_at,
      pr.id as item_id
    from public.merge_requests as pr
    left join public.repositories as repo
      on repo.id = pr.repository_id and repo.workspace_id = p_workspace_id
    where pr.workspace_id = p_workspace_id
      and (
        (p_pr_number is not null and pr.number = p_pr_number)
        or (v_like is not null and pr.title ilike v_like escape '\')
      )
    order by item_rank, pr.provider_updated_at desc, pr.id desc
    limit v_limit
  ) as matched_prs;

  if p_include_reviews then
    select coalesce(jsonb_agg(item order by item_rank, item_created_at desc, item_id desc), '[]'::jsonb)
    into v_reviews
    from (
      select
        jsonb_build_object(
          'id', review.id,
          'repository_id', review.repository_id,
          'repository_full_name', coalesce(repo.full_name, ''),
          'pr_number', review.pr_number,
          'title', resolved.title,
          'status', case
            when review.superseded_at is not null then 'superseded'
            when review.decision is not null then 'completed'
            else 'open'
          end,
          'decision', review.decision,
          'severity', review.severity,
          'suggested_severity', review.suggested_severity,
          'created_at', review.created_at,
          'repository_disconnected_at', repo.disconnected_at
        ) as item,
        case
          when p_pr_number is not null and review.pr_number = p_pr_number then 0
          when v_lower is not null and resolved.title is not null and lower(resolved.title) = v_lower then 1
          when v_prefix is not null and resolved.title is not null and resolved.title ilike v_prefix escape '\' then 2
          else 3
        end as item_rank,
        review.created_at as item_created_at,
        review.id as item_id
      from public.scan_reviews as review
      left join public.repositories as repo
        on repo.id = review.repository_id and repo.workspace_id = p_workspace_id
      left join public.scan_runs as run
        on run.id = review.scan_run_id and run.workspace_id = p_workspace_id
      left join public.merge_requests as live_mr
        on live_mr.id = run.merge_request_id and live_mr.workspace_id = p_workspace_id
      cross join lateral (
        select case when live_mr.id is not null then live_mr.title else review.pr_title end as title
      ) as resolved
      where review.workspace_id = p_workspace_id
        and (
          (p_pr_number is not null and review.pr_number = p_pr_number)
          or (v_like is not null and resolved.title is not null and resolved.title ilike v_like escape '\')
        )
      order by item_rank, review.created_at desc, review.id desc
      limit v_limit
    ) as matched_reviews;
  end if;

  return jsonb_build_object('pull_requests', v_pull_requests, 'reviews', v_reviews);
end;
$$;

revoke all on function public.search_workspace(uuid, boolean, integer, text, integer)
  from public, anon, authenticated;
grant execute on function public.search_workspace(uuid, boolean, integer, text, integer)
  to service_role;

-- 5) Audit actions, capture allowlist, and non-duplicate purge trigger ---------------------------

create or replace function public.audit_category(p_action text)
returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_action in (
      'policy.created', 'policy.edited', 'policy.submitted', 'policy.approved', 'policy.rejected',
      'policy.published', 'policy.moved_to_draft', 'policy.turned_on', 'policy.turned_off',
      'policy.deleted', 'policy.exported',
      'policy.read_confirmation_turned_on', 'policy.read_confirmation_turned_off')
      then 'policies'
    when p_action in (
      'label.created', 'label.edited', 'label.deleted', 'label.merged', 'label.policies_changed')
      then 'labels'
    when p_action in (
      'member.invited', 'member.invite_rotated', 'member.invite_cancelled', 'member.joined',
      'member.invite_declined', 'member.role_changed', 'member.disabled', 'member.enabled',
      'member.removed', 'member.left', 'member.ownership_transferred', 'member.account_relinked',
      'member.renamed') then 'members'
    when p_action in ('join_code.created', 'join_code.revealed', 'join_code.revoked') then 'join_codes'
    when p_action in ('api_key.created', 'api_key.revoked') then 'api_keys'
    when p_action in (
      'github.connected', 'github.disconnected', 'github.repository_linked',
      'github.repository_unlinked', 'github.app_created', 'github.suspended', 'github.unsuspended',
      'repository.history_deleted') then 'github'
    when p_action in (
      'scanner.setup_pr_opened', 'scanner.trust_changed', 'scanner.settings_changed',
      'scanner.rerun_requested') then 'scanner'
    when p_action in ('pull_request.merged', 'pull_request.closed', 'pull_request.reopened')
      then 'pull_requests'
    when p_action in (
      'review.taken', 'review.reassigned', 'review.decided', 'review.decision_edited',
      'risk_type.added', 'risk_type.removed') then 'reviews'
    when p_action in (
      'training.downloaded', 'training.sample_excluded', 'training.sample_included',
      'training.retention_changed') then 'training'
    when p_action in (
      'workspace.created', 'workspace.renamed', 'workspace.deleted', 'workspace.restored',
      'workspace.purge_requested', 'workspace.purged', 'workspace.banner_changed',
      'workspace.review_setting_changed', 'workspace.self_approval_changed',
      'workspace.notification_rules_changed', 'workspace.audit_started',
      'channel.connected', 'channel.replaced', 'channel.paused', 'channel.resumed',
      'channel.updated', 'channel.disconnected') then 'workspace'
    when p_action in (
      'announcement.created', 'announcement.edited', 'announcement.ended',
      'announcement.deleted') then 'announcements'
    when p_action = 'audit.exported' then 'audit'
  end;
$$;

create or replace function public.audit_capture(
  p_workspace_id uuid,
  p_action text,
  p_target_type text,
  p_target_id text,
  p_target_label text,
  p_details jsonb default '{}'
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A missing workspace ID is not a cascade: it falls through and fails the change.
  if p_workspace_id is not null
    and p_action not in ('workspace.deleted', 'workspace.purged')
    and not exists (select 1 from public.workspaces where id = p_workspace_id)
  then
    return;
  end if;
  perform public.audit_record(
    p_workspace_id, p_action, p_target_type, p_target_id, p_target_label, p_details);
end;
$$;

create or replace function public.audit_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- Soft-deleted workspaces already wrote workspace.deleted on transition to deleted.
    if old.deleted_at is null then
      perform public.audit_capture(
        old.id, 'workspace.deleted', 'workspace', old.id::text, old.name);
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    perform public.audit_record(new.id, 'workspace.created', 'workspace', new.id::text, new.name);
    return null;
  end if;
  if new.name is distinct from old.name then
    perform public.audit_record(
      new.id, 'workspace.renamed', 'workspace', new.id::text, new.name,
      public.audit_changes(to_jsonb(old), to_jsonb(new), '{name}'));
  end if;
  if new.banner_url is distinct from old.banner_url then
    perform public.audit_record(
      new.id, 'workspace.banner_changed', 'workspace', new.id::text, new.name);
  end if;
  if new.policy_review_enabled is distinct from old.policy_review_enabled
    and current_setting('zentra.audit_bulk', true) is distinct from 'review'
  then
    perform public.audit_record(
      new.id, 'workspace.review_setting_changed', 'workspace', new.id::text, new.name,
      jsonb_build_object(
        'before', jsonb_build_object('enabled', old.policy_review_enabled),
        'after', jsonb_build_object('enabled', new.policy_review_enabled)));
  end if;
  return null;
end;
$$;

create or replace function zentra_invites.end_membership()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  current_email text;
  retired record;
begin
  select lower(btrim(email)) into current_email from auth.users where id=old.user_id;
  for retired in
    update public.workspace_email_invites
    set cancelled_at=now()
    where workspace_id=old.workspace_id and cancelled_at is null and consumed_at is null
      and (email=lower(btrim(old.email)) or email=current_email or creator=old.user_id)
    returning id,job_id
  loop
    perform public.close_email(retired.job_id,'cancelled','invite_finished');
    if exists(
      select 1 from public.workspaces
      where id = old.workspace_id
        and lifecycle_state = 'active'
        and deleted_at is null
    ) then
      perform public.audit_record(old.workspace_id,'member.invite_cancelled','member',
        retired.id::text,'','{"role":"reviewer"}');
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function zentra_invites.end_membership() from public, anon, authenticated;

-- 6) Fence background delivery, announcement, and reminder queues to active workspaces -----------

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
      join public.workspaces as w
        on w.id = c.workspace_id
       and w.lifecycle_state = 'active'
       and w.deleted_at is null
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
      join public.workspaces as w
        on w.id = a.workspace_id
       and w.lifecycle_state = 'active'
       and w.deleted_at is null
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
      join public.workspaces as w
        on w.id = c.workspace_id
       and w.lifecycle_state = 'active'
       and w.deleted_at is null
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

  -- Cancel deliveries for deleted/purging workspaces or disabled/changed channels.
  update public.notification_channel_deliveries as d
  set state = 'cancelled',
      last_error_code = case
        when w.lifecycle_state <> 'active' or w.deleted_at is not null then 'workspace_deleted'
        else 'channel_disabled'
      end,
      last_error_detail = case
        when w.lifecycle_state <> 'active' or w.deleted_at is not null then 'Workspace was deleted.'
        else 'Channel was paused, changed, or turned off this message.'
      end,
      lease_token = null,
      lease_expires_at = null,
      finished_at = now()
  from public.notification_channels as c
  join public.workspaces as w on w.id = c.workspace_id
  where d.channel_id = c.id
    and (
      d.state = 'queued'
      or (d.state = 'sending' and d.lease_expires_at <= now())
    )
    and (
      w.lifecycle_state <> 'active'
      or w.deleted_at is not null
      or c.status <> 'active'
      or c.paused
      or c.webhook_version <> d.webhook_version
      or (
        d.event_type <> 'workspace.announcement'
        and not (d.event_type = any(c.enabled_events))
      )
    );

  for v_channel in
    select c.*
    from public.notification_channels as c
    join public.workspaces as w
      on w.id = c.workspace_id
     and w.lifecycle_state = 'active'
     and w.deleted_at is null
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

create or replace function public.list_due_announcements(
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
    and (a.workspace_id is null or public.is_workspace_active(a.workspace_id))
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

create or replace function public.claim_announcement_dispatch(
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
    and (workspace_id is null or public.is_workspace_active(workspace_id))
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

revoke all on function
  public.list_due_announcements(timestamptz, integer),
  public.claim_announcement_dispatch(uuid, integer, integer)
from public, anon, authenticated;
grant execute on function
  public.list_due_announcements(timestamptz, integer),
  public.claim_announcement_dispatch(uuid, integer, integer)
to service_role;

create or replace function public.list_overdue_scan_reviews(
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
  join public.workspaces as w
    on w.id = sr.workspace_id
   and w.lifecycle_state = 'active'
   and w.deleted_at is null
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
      from public.scan_review_overdue_reminders as rem
      where rem.review_id = sr.id
    )
    and not exists (
      select 1
      from public.notification_events as ev
      where ev.type = 'workspace.scan_review_overdue'
        and ev.dedupe_key = 'scan-review-overdue:' || sr.id::text
    )
  order by sr.created_at asc, sr.id asc
  limit least(greatest(coalesce(p_limit, 200), 1), 1000);
$$;

create or replace function public.claim_overdue_scan_review_reminder(p_review_id uuid)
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
  join public.workspaces as w
    on w.id = sr.workspace_id
   and w.lifecycle_state = 'active'
   and w.deleted_at is null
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

  insert into public.scan_review_overdue_reminders (review_id, reminded_at)
  values (v_review.id, now())
  on conflict (review_id) do nothing;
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

revoke all on function
  public.list_overdue_scan_reviews(timestamptz, integer),
  public.claim_overdue_scan_review_reminder(uuid)
from public, anon, authenticated;
grant execute on function
  public.list_overdue_scan_reviews(timestamptz, integer),
  public.claim_overdue_scan_review_reminder(uuid)
to service_role;

-- 7) Durable purge job tracking (no FK so cleanup survives hard deletion) -----------------------

create table public.workspace_purge_jobs (
  workspace_id uuid primary key,
  owner_id uuid,
  workspace_name text not null,
  deleted_at timestamptz not null,
  purge_after timestamptz not null,
  state text not null default 'purging'
    check (state in ('purging', 'db_deleted', 'completed')),
  attempts integer not null default 0 check (attempts >= 0),
  lease_token uuid,
  lease_expires_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  last_error_type text check (last_error_type is null or char_length(last_error_type) <= 80),
  requested_at timestamptz not null default now(),
  db_deleted_at timestamptz,
  completed_at timestamptz
);

create index workspace_purge_jobs_due_idx
  on public.workspace_purge_jobs (next_attempt_at, requested_at)
  where state in ('purging', 'db_deleted');

alter table public.workspace_purge_jobs enable row level security;
revoke all on table public.workspace_purge_jobs
  from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.workspace_purge_jobs to service_role;

-- 8) Atomic soft-delete, list, restore, and purge RPCs -------------------------------------------

create function public.soft_delete_workspace(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_expected_name text default null,
  p_expected_revision integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_now timestamptz := now();
  v_purge_after timestamptz;
  v_new_revision integer;
  v_revoked_keys integer := 0;
  v_revoked_codes integer := 0;
  v_cancelled_invites integer := 0;
  v_cancelled_deliveries integer := 0;
  v_invite record;
begin
  -- Always lock the workspace row first to match ownership transfer lock order.
  select * into v_ws
  from public.workspaces
  where id = p_workspace_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if not exists (
    select 1
    from public.workspace_memberships
    where workspace_id = p_workspace_id
      and user_id = p_actor_id
      and role = 'owner'
      and status = 'active'
  ) then
    return jsonb_build_object('result', 'forbidden');
  end if;

  if v_ws.lifecycle_state = 'purging' then
    return jsonb_build_object('result', 'purging');
  end if;

  -- Repeated delete is idempotent and must never extend purge_after or bump revision.
  if v_ws.lifecycle_state = 'deleted' then
    return jsonb_build_object(
      'result', 'already_deleted',
      'workspaceId', v_ws.id,
      'deletedAt', v_ws.deleted_at,
      'purgeAfter', v_ws.purge_after,
      'revision', v_ws.lifecycle_revision
    );
  end if;

  if p_expected_revision is not null and v_ws.lifecycle_revision <> p_expected_revision then
    return jsonb_build_object('result', 'revision_conflict', 'revision', v_ws.lifecycle_revision);
  end if;

  if p_expected_name is not null and btrim(p_expected_name) <> btrim(v_ws.name) then
    return jsonb_build_object('result', 'confirmation_mismatch');
  end if;

  v_purge_after := v_now + interval '30 days';
  v_new_revision := v_ws.lifecycle_revision + 1;

  update public.workspaces
  set lifecycle_state = 'deleted',
      deleted_at = v_now,
      purge_after = v_purge_after,
      deleted_by = p_actor_id,
      lifecycle_revision = v_new_revision,
      updated_at = v_now
  where id = p_workspace_id;

  -- Remove from default workspace selection immediately.
  update public.workspace_memberships
  set is_default = false,
      updated_at = v_now
  where workspace_id = p_workspace_id
    and is_default;

  -- Revoke all active API keys (they never auto-reactivate on restore).
  update public.api_keys
  set revoked_at = v_now
  where workspace_id = p_workspace_id
    and revoked_at is null;
  get diagnostics v_revoked_keys = row_count;

  -- Revoke all active join codes (they never auto-reactivate on restore).
  update public.workspace_join_codes
  set revoked_at = v_now
  where workspace_id = p_workspace_id
    and revoked_at is null;
  get diagnostics v_revoked_codes = row_count;

  -- Cancel all pending email invitations and close their queued emails.
  for v_invite in
    update public.workspace_email_invites
    set cancelled_at = v_now
    where workspace_id = p_workspace_id
      and cancelled_at is null
      and consumed_at is null
    returning id, job_id
  loop
    v_cancelled_invites := v_cancelled_invites + 1;
    if v_invite.job_id is not null then
      perform public.close_email(v_invite.job_id, 'cancelled', 'invite_finished');
    end if;
  end loop;

  -- Drop legacy pending invitations so they cannot be accepted after restore.
  delete from public.workspace_memberships
  where workspace_id = p_workspace_id
    and status = 'invited';

  -- Cancel queued or in-flight channel deliveries.
  update public.notification_channel_deliveries
  set state = 'cancelled',
      last_error_code = 'workspace_deleted',
      last_error_detail = 'Workspace was deleted.',
      lease_token = null,
      lease_expires_at = null,
      finished_at = v_now
  where workspace_id = p_workspace_id
    and state in ('queued', 'sending');
  get diagnostics v_cancelled_deliveries = row_count;

  -- Pause retained GitHub connections so restore never silently resumes sync or webhooks.
  -- Always stamp a fresh paused_at so an in-flight sync from an earlier restore cannot clear it.
  update public.repository_connections
  set paused_at = v_now,
      updated_at = v_now
  where workspace_id = p_workspace_id;

  perform public.audit_record(
    p_workspace_id,
    'workspace.deleted',
    'workspace',
    p_workspace_id::text,
    v_ws.name,
    jsonb_build_object(
      'deleted_at', v_now,
      'purge_after', v_purge_after,
      'revision', v_new_revision,
      'revoked_api_keys', v_revoked_keys,
      'revoked_join_codes', v_revoked_codes,
      'cancelled_invites', v_cancelled_invites,
      'cancelled_deliveries', v_cancelled_deliveries
    )
  );

  return jsonb_build_object(
    'result', 'deleted',
    'workspaceId', p_workspace_id,
    'deletedAt', v_now,
    'purgeAfter', v_purge_after,
    'revision', v_new_revision
  );
end;
$$;

create function public.list_deleted_workspaces(
  p_actor_id uuid,
  p_limit integer default 50,
  p_cursor_deleted_at timestamptz default null,
  p_cursor_id uuid default null
)
returns table (
  id uuid,
  name text,
  deleted_at timestamptz,
  purge_after timestamptz,
  lifecycle_state text,
  lifecycle_revision integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    w.id,
    w.name,
    w.deleted_at,
    w.purge_after,
    w.lifecycle_state,
    w.lifecycle_revision
  from public.workspaces as w
  join public.workspace_memberships as m
    on m.workspace_id = w.id
  where m.user_id = p_actor_id
    and m.role = 'owner'
    and m.status = 'active'
    and w.lifecycle_state in ('deleted', 'purging')
    and (
      p_cursor_deleted_at is null
      or (w.deleted_at, w.id) < (p_cursor_deleted_at, p_cursor_id)
    )
  order by w.deleted_at desc, w.id desc
  limit least(greatest(coalesce(p_limit, 50), 1), 100) + 1;
$$;

create function public.restore_workspace(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_expected_revision integer default null,
  p_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_now timestamptz := now();
  v_new_name text;
  v_new_revision integer;
  v_has_integrations boolean := false;
begin
  select * into v_ws
  from public.workspaces
  where id = p_workspace_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  -- Owner alone may restore; return not_found for everyone else to avoid leaking existence.
  if not exists (
    select 1
    from public.workspace_memberships
    where workspace_id = p_workspace_id
      and user_id = p_actor_id
      and role = 'owner'
      and status = 'active'
  ) then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_ws.lifecycle_state = 'active' then
    return jsonb_build_object(
      'result', 'not_deleted',
      'workspaceId', v_ws.id,
      'name', v_ws.name,
      'state', 'active',
      'revision', v_ws.lifecycle_revision
    );
  end if;

  -- Inclusive deadline: at or past purge_after the workspace is no longer restorable.
  if v_ws.lifecycle_state = 'purging' or v_ws.purge_after <= v_now then
    return jsonb_build_object(
      'result', 'restore_window_closed',
      'deletedAt', v_ws.deleted_at,
      'purgeAfter', v_ws.purge_after
    );
  end if;

  if p_expected_revision is not null and v_ws.lifecycle_revision <> p_expected_revision then
    return jsonb_build_object('result', 'revision_conflict', 'revision', v_ws.lifecycle_revision);
  end if;

  if p_name is not null then
    v_new_name := btrim(p_name);
    if char_length(v_new_name) < 1 or char_length(v_new_name) > 100 then
      return jsonb_build_object('result', 'invalid_name');
    end if;
  else
    v_new_name := v_ws.name;
  end if;

  v_new_revision := v_ws.lifecycle_revision + 1;

  update public.workspaces
  set lifecycle_state = 'active',
      deleted_at = null,
      purge_after = null,
      deleted_by = null,
      name = v_new_name,
      lifecycle_revision = v_new_revision,
      updated_at = v_now
  where id = p_workspace_id;

  -- Restore default only when the owner has no other active default workspace.
  if not exists (
    select 1
    from public.workspace_memberships as m
    join public.workspaces as w on w.id = m.workspace_id
    where m.user_id = p_actor_id
      and m.status = 'active'
      and m.is_default
      and w.lifecycle_state = 'active'
      and w.deleted_at is null
  ) then
    begin
      update public.workspace_memberships
      set is_default = true,
          updated_at = v_now
      where workspace_id = p_workspace_id
        and user_id = p_actor_id
        and status = 'active';
    exception when unique_violation then
      null;
    end;
  end if;

  -- Revoked API keys, join codes, invitations, and cancelled deliveries stay revoked.
  -- Retained GitHub connections stay paused until owner-triggered verification/sync.
  select exists (
    select 1
    from public.repository_connections
    where workspace_id = p_workspace_id
      and paused_at is not null
  ) into v_has_integrations;

  perform public.audit_record(
    p_workspace_id,
    'workspace.restored',
    'workspace',
    p_workspace_id::text,
    v_new_name,
    jsonb_build_object(
      'previous_deleted_at', v_ws.deleted_at,
      'previous_purge_after', v_ws.purge_after,
      'revision', v_new_revision,
      'renamed', v_new_name is distinct from v_ws.name
    )
  );

  return jsonb_build_object(
    'result', 'restored',
    'workspaceId', p_workspace_id,
    'name', v_new_name,
    'state', 'active',
    'revision', v_new_revision,
    'integrationState', case when v_has_integrations then 'paused' else 'none' end
  );
end;
$$;

create function public.claim_due_workspace_purges(
  p_limit integer default 25,
  p_lease_seconds integer default 300
)
returns table (
  workspace_id uuid,
  workspace_name text,
  state text,
  attempts integer,
  lease_token uuid
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_cap integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_lease_interval interval := make_interval(secs => greatest(coalesce(p_lease_seconds, 300), 30));
  v_ws record;
  v_job record;
  v_token uuid;
  v_owner uuid;
begin
  -- Transition due deleted workspaces into purging under row locks.
  for v_ws in
    select w.id, w.name, w.deleted_at, w.purge_after, w.lifecycle_revision
    from public.workspaces as w
    where w.lifecycle_state = 'deleted'
      and w.purge_after <= v_now
    order by w.purge_after asc, w.id asc
    limit v_cap
    for update skip locked
  loop
    select m.user_id into v_owner
    from public.workspace_memberships as m
    where m.workspace_id = v_ws.id
      and m.role = 'owner'
      and m.status = 'active'
    limit 1;

    update public.workspaces
    set lifecycle_state = 'purging',
        lifecycle_revision = v_ws.lifecycle_revision + 1,
        updated_at = v_now
    where id = v_ws.id;

    insert into public.workspace_purge_jobs (
      workspace_id, owner_id, workspace_name, deleted_at, purge_after, state, next_attempt_at
    )
    values (
      v_ws.id, v_owner, v_ws.name, v_ws.deleted_at, v_ws.purge_after, 'purging', v_now
    )
    on conflict on constraint workspace_purge_jobs_pkey do nothing;

    perform public.audit_record(
      v_ws.id,
      'workspace.purge_requested',
      'workspace',
      v_ws.id::text,
      v_ws.name,
      jsonb_build_object(
        'deleted_at', v_ws.deleted_at,
        'purge_after', v_ws.purge_after,
        'revision', v_ws.lifecycle_revision + 1
      )
    );
  end loop;

  -- Claim bounded due purge jobs (including retries after storage failure).
  for v_job in
    select j.workspace_id, j.workspace_name, j.state, j.attempts
    from public.workspace_purge_jobs as j
    where j.state in ('purging', 'db_deleted')
      and j.next_attempt_at <= v_now
      and (j.lease_expires_at is null or j.lease_expires_at <= v_now)
    order by j.next_attempt_at asc, j.requested_at asc
    limit v_cap
    for update skip locked
  loop
    v_token := gen_random_uuid();
    update public.workspace_purge_jobs
    set lease_token = v_token,
        lease_expires_at = v_now + v_lease_interval,
        attempts = v_job.attempts + 1
    where workspace_purge_jobs.workspace_id = v_job.workspace_id;

    workspace_id := v_job.workspace_id;
    workspace_name := v_job.workspace_name;
    state := v_job.state;
    attempts := v_job.attempts + 1;
    lease_token := v_token;
    return next;
  end loop;
end;
$$;

create function public.purge_workspace_row(
  p_workspace_id uuid,
  p_lease_token uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.workspace_purge_jobs%rowtype;
  v_now timestamptz := now();
begin
  select * into v_job
  from public.workspace_purge_jobs
  where workspace_id = p_workspace_id
    and lease_token = p_lease_token
    and state in ('purging', 'db_deleted')
  for update;

  if not found then
    return jsonb_build_object('result', 'lease_lost');
  end if;

  if v_job.state = 'db_deleted' then
    return jsonb_build_object('result', 'already_deleted');
  end if;

  -- Cascade deletes dependent rows; workspace_audit_log has no FK and stays locked.
  delete from public.workspaces
  where id = p_workspace_id
    and lifecycle_state = 'purging';

  update public.workspace_purge_jobs
  set state = 'db_deleted',
      db_deleted_at = v_now
  where workspace_id = p_workspace_id;

  return jsonb_build_object('result', 'db_deleted');
end;
$$;

create function public.finish_workspace_purge(
  p_workspace_id uuid,
  p_lease_token uuid,
  p_error_type text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.workspace_purge_jobs%rowtype;
  v_now timestamptz := now();
  v_backoff interval;
begin
  select * into v_job
  from public.workspace_purge_jobs
  where workspace_id = p_workspace_id
    and lease_token = p_lease_token
    and state in ('purging', 'db_deleted')
  for update;

  if not found then
    return jsonb_build_object('result', 'lease_lost');
  end if;

  if p_error_type is null then
    update public.workspace_purge_jobs
    set state = 'completed',
        completed_at = v_now,
        lease_token = null,
        lease_expires_at = null,
        last_error_type = null
    where workspace_id = p_workspace_id;

    perform public.audit_capture(
      p_workspace_id,
      'workspace.purged',
      'workspace',
      p_workspace_id::text,
      v_job.workspace_name,
      jsonb_build_object(
        'deleted_at', v_job.deleted_at,
        'purge_after', v_job.purge_after,
        'attempts', v_job.attempts
      )
    );

    return jsonb_build_object('result', 'completed');
  end if;

  v_backoff := make_interval(secs => least(300 * (2 ^ least(v_job.attempts, 6))::integer, 86400));

  update public.workspace_purge_jobs
  set lease_token = null,
      lease_expires_at = null,
      last_error_type = left(p_error_type, 80),
      next_attempt_at = v_now + v_backoff
  where workspace_id = p_workspace_id;

  return jsonb_build_object('result', 'retry_scheduled');
end;
$$;

revoke all on function
  public.soft_delete_workspace(uuid, uuid, text, integer),
  public.list_deleted_workspaces(uuid, integer, timestamptz, uuid),
  public.restore_workspace(uuid, uuid, integer, text),
  public.claim_due_workspace_purges(integer, integer),
  public.purge_workspace_row(uuid, uuid),
  public.finish_workspace_purge(uuid, uuid, text)
from public, anon, authenticated;

grant execute on function
  public.soft_delete_workspace(uuid, uuid, text, integer),
  public.list_deleted_workspaces(uuid, integer, timestamptz, uuid),
  public.restore_workspace(uuid, uuid, integer, text),
  public.claim_due_workspace_purges(integer, integer),
  public.purge_workspace_row(uuid, uuid),
  public.finish_workspace_purge(uuid, uuid, text)
to service_role;
