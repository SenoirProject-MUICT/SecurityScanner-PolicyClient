-- KAN-139 (B2): Workspace Slack and Discord webhook channels.
--
-- Builds on 20270127000000_announcements.sql (origin/main).
-- - public.notification_channels: safe metadata only (provider, label, masked 4-char hint,
--   status, paused flag, privacy toggle hide_names, enabled event types, last test/delivery
--   status & safe error reason). Active workspace members may SELECT; only the service role writes.
-- - public.notification_channel_secrets: server-only table holding the encrypted webhook URL
--   ciphertext. Zero access for public, anon, or authenticated. Deleting a channel cascades.
-- - Audit triggers record channel.connected, channel.replaced, channel.paused, channel.resumed,
--   channel.updated, and channel.disconnected without any webhook URL, token, ciphertext, or label.

create table public.notification_channels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider text not null check (provider in ('slack', 'discord')),
  label text not null check (
    char_length(label) between 1 and 80
    and label = btrim(label)
    and label !~ E'[\\x00-\\x1f\\x7f]'
    and label !~ E'[\\u061c\\u200b-\\u200f\\u202a-\\u202e\\u2060\\u2066-\\u2069\\ufeff]'
  ),
  webhook_hint text not null check (
    char_length(webhook_hint) = 4
    and webhook_hint ~ '^[A-Za-z0-9_-]{4}$'
  ),
  status text not null default 'active' check (status in ('active', 'broken')),
  paused boolean not null default false,
  hide_names boolean not null default false,
  enabled_events text[] not null default array[
    'workspace.scan_blocked',
    'workspace.scan_review_assigned',
    'workspace.scan_review_overdue',
    'workspace.policy_published',
    'workspace.policy_deactivated',
    'workspace.policy_ending_soon',
    'workspace.github_connection_lost',
    'app.announcement'
  ]::text[] check (
    array_position(enabled_events, null) is null
    and enabled_events <@ array[
      'workspace.scan_blocked',
      'workspace.scan_review_assigned',
      'workspace.scan_review_overdue',
      'workspace.policy_published',
      'workspace.policy_changed',
      'workspace.policy_deactivated',
      'workspace.policy_ending_soon',
      'workspace.policy_waiting_approval',
      'workspace.github_connection_lost',
      'app.announcement'
    ]::text[]
  ),
  last_test_at timestamptz,
  last_test_status text check (last_test_status is null or last_test_status in ('sent', 'failed')),
  last_test_error text check (last_test_error is null or char_length(last_test_error) <= 160),
  last_delivery_at timestamptz,
  last_delivery_status text check (
    last_delivery_status is null or last_delivery_status in ('sent', 'failed')
  ),
  last_delivery_error text check (
    last_delivery_error is null or char_length(last_delivery_error) <= 160
  ),
  broken_reason text check (broken_reason is null or char_length(broken_reason) <= 160),
  broken_at timestamptz,
  webhook_version integer not null default 1 check (webhook_version >= 1),
  revision integer not null default 1 check (revision >= 1),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index notification_channels_workspace_idx
  on public.notification_channels (workspace_id, created_at asc, id asc);

-- Server-only encrypted webhook storage. No workspace_id column and no authenticated access.
create table public.notification_channel_secrets (
  channel_id uuid primary key references public.notification_channels(id) on delete cascade,
  webhook_url_ciphertext text not null check (char_length(webhook_url_ciphertext) between 1 and 4096),
  key_version integer not null default 1 check (key_version >= 1),
  secret_rotated_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.notification_channels enable row level security;
revoke all on table public.notification_channels from public, anon, authenticated, service_role;
grant select on table public.notification_channels to authenticated;
grant select, insert, update, delete on table public.notification_channels to service_role;

create policy "Members read own workspace notification channels"
  on public.notification_channels
  for select to authenticated
  using (
    exists (
      select 1
      from public.workspace_memberships membership
      where membership.workspace_id = notification_channels.workspace_id
        and membership.user_id = (select auth.uid())
        and membership.status = 'active'
    )
  );

alter table public.notification_channel_secrets enable row level security;
revoke all on table public.notification_channel_secrets from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.notification_channel_secrets to service_role;

-- Enforce immutability, monotonic versions, and the 10-channel workspace limit under a lock.
create function public.enforce_notification_channel_rules()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.revision <> 1 or new.webhook_version <> 1 then
      raise exception 'New notification channels must start at version 1.'
        using errcode = 'check_violation';
    end if;
    perform pg_advisory_xact_lock(
      hashtextextended('zentra.notification_channels:' || new.workspace_id::text, 0)
    );
    if (
      select count(*)
      from public.notification_channels c
      where c.workspace_id = new.workspace_id
    ) >= 10 then
      raise exception 'This workspace already has 10 notification channels.'
        using errcode = 'program_limit_exceeded';
    end if;
    return new;
  end if;

  -- Allow FK ON DELETE SET NULL when an author's account is removed.
  if pg_trigger_depth() > 1
    and (to_jsonb(new) - 'created_by' - 'updated_by')
      = (to_jsonb(old) - 'created_by' - 'updated_by')
  then
    return new;
  end if;

  if new.id is distinct from old.id
    or new.workspace_id is distinct from old.workspace_id
    or new.provider is distinct from old.provider
    or new.created_at is distinct from old.created_at
  then
    raise exception 'Channel identity, workspace, and provider cannot change.'
      using errcode = 'check_violation';
  end if;

  if new.webhook_version < old.webhook_version or new.webhook_version > old.webhook_version + 1 then
    raise exception 'Channel webhook version must stay the same or increment by 1.'
      using errcode = 'check_violation';
  end if;

  if new.revision < old.revision or new.revision > old.revision + 1 then
    raise exception 'Channel revision must stay the same or increment by 1.'
      using errcode = 'check_violation';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.enforce_notification_channel_rules()
  from public, anon, authenticated, service_role;

create trigger enforce_notification_channel_rules
  before insert or update on public.notification_channels
  for each row execute function public.enforce_notification_channel_rules();

-- Built on 20270127000000_announcements.sql (origin/main).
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
      'workspace.created', 'workspace.renamed', 'workspace.deleted', 'workspace.banner_changed',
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

-- Records connect, replace, pause, resume, update and disconnect without secrets, URLs, or labels.
create function public.audit_notification_channel()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_changed text[];
begin
  if tg_op = 'INSERT' then
    perform public.audit_capture(
      new.workspace_id,
      'channel.connected',
      'notification_channel',
      new.id::text,
      '',
      jsonb_build_object(
        'provider', new.provider,
        'hide_names', new.hide_names,
        'enabled_events_count', coalesce(array_length(new.enabled_events, 1), 0),
        'webhook_version', new.webhook_version
      )
    );
    return new;
  end if;

  if tg_op = 'DELETE' then
    perform public.audit_capture(
      old.workspace_id,
      'channel.disconnected',
      'notification_channel',
      old.id::text,
      '',
      jsonb_build_object(
        'provider', old.provider,
        'webhook_version', old.webhook_version
      )
    );
    return old;
  end if;

  -- Skip FK ON DELETE SET NULL when an author's account is removed.
  if pg_trigger_depth() > 1
    and (to_jsonb(new) - 'created_by' - 'updated_by')
      = (to_jsonb(old) - 'created_by' - 'updated_by')
  then
    return new;
  end if;

  if new.webhook_version > old.webhook_version then
    perform public.audit_capture(
      new.workspace_id,
      'channel.replaced',
      'notification_channel',
      new.id::text,
      '',
      jsonb_build_object(
        'provider', new.provider,
        'webhook_version', new.webhook_version
      )
    );
    return new;
  end if;

  if old.paused is false and new.paused is true then
    perform public.audit_capture(
      new.workspace_id,
      'channel.paused',
      'notification_channel',
      new.id::text,
      '',
      jsonb_build_object('provider', new.provider)
    );
    return new;
  end if;

  if old.paused is true and new.paused is false then
    perform public.audit_capture(
      new.workspace_id,
      'channel.resumed',
      'notification_channel',
      new.id::text,
      '',
      jsonb_build_object('provider', new.provider)
    );
    return new;
  end if;

  v_changed := array_remove(array[
    case when new.label is distinct from old.label then 'label' end,
    case when new.hide_names is distinct from old.hide_names then 'hide_names' end,
    case when new.enabled_events is distinct from old.enabled_events then 'enabled_events' end
  ], null);

  if coalesce(array_length(v_changed, 1), 0) > 0 then
    perform public.audit_capture(
      new.workspace_id,
      'channel.updated',
      'notification_channel',
      new.id::text,
      '',
      jsonb_build_object(
        'provider', new.provider,
        'hide_names', new.hide_names,
        'enabled_events_count', coalesce(array_length(new.enabled_events, 1), 0),
        'changed_fields', to_jsonb(v_changed)
      )
    );
  end if;

  return new;
end;
$$;

revoke all on function public.audit_notification_channel()
  from public, anon, authenticated, service_role;

create trigger audit_notification_channels
  after insert or update or delete on public.notification_channels
  for each row execute function public.audit_notification_channel();

-- Atomic connect: inserts safe metadata and server-only encrypted webhook URL in one transaction.
create function public.create_notification_channel(
  p_workspace_id uuid,
  p_provider text,
  p_label text,
  p_webhook_hint text,
  p_webhook_url_ciphertext text,
  p_key_version integer,
  p_hide_names boolean,
  p_enabled_events text[],
  p_last_test_at timestamptz,
  p_actor_id uuid
)
returns public.notification_channels
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.notification_channels%rowtype;
begin
  insert into public.notification_channels (
    workspace_id,
    provider,
    label,
    webhook_hint,
    status,
    paused,
    hide_names,
    enabled_events,
    last_test_at,
    last_test_status,
    last_test_error,
    created_by,
    updated_by
  ) values (
    p_workspace_id,
    p_provider,
    p_label,
    p_webhook_hint,
    'active',
    false,
    coalesce(p_hide_names, false),
    p_enabled_events,
    p_last_test_at,
    'sent',
    null,
    p_actor_id,
    p_actor_id
  )
  returning * into v_row;

  insert into public.notification_channel_secrets (
    channel_id,
    webhook_url_ciphertext,
    key_version,
    secret_rotated_at,
    updated_at
  ) values (
    v_row.id,
    p_webhook_url_ciphertext,
    coalesce(p_key_version, 1),
    now(),
    now()
  );

  return v_row;
end;
$$;

revoke all on function public.create_notification_channel(
  uuid, text, text, text, text, integer, boolean, text[], timestamptz, uuid
) from public, anon, authenticated;
grant execute on function public.create_notification_channel(
  uuid, text, text, text, text, integer, boolean, text[], timestamptz, uuid
) to service_role;

-- Atomic webhook replacement: rotates encrypted secret and bumps webhook_version + revision together.
create function public.replace_notification_channel_webhook(
  p_workspace_id uuid,
  p_channel_id uuid,
  p_expected_revision integer,
  p_webhook_hint text,
  p_webhook_url_ciphertext text,
  p_key_version integer,
  p_last_test_at timestamptz,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.notification_channels%rowtype;
begin
  select * into v_row
  from public.notification_channels
  where id = p_channel_id
    and workspace_id = p_workspace_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if p_expected_revision is not null and v_row.revision <> p_expected_revision then
    return jsonb_build_object('result', 'revision_conflict');
  end if;

  update public.notification_channels
  set
    webhook_hint = p_webhook_hint,
    status = 'active',
    broken_reason = null,
    broken_at = null,
    last_test_at = p_last_test_at,
    last_test_status = 'sent',
    last_test_error = null,
    webhook_version = v_row.webhook_version + 1,
    revision = v_row.revision + 1,
    updated_by = p_actor_id
  where id = v_row.id
  returning * into v_row;

  insert into public.notification_channel_secrets (
    channel_id,
    webhook_url_ciphertext,
    key_version,
    secret_rotated_at,
    updated_at
  ) values (
    v_row.id,
    p_webhook_url_ciphertext,
    coalesce(p_key_version, 1),
    now(),
    now()
  )
  on conflict (channel_id) do update
  set
    webhook_url_ciphertext = excluded.webhook_url_ciphertext,
    key_version = excluded.key_version,
    secret_rotated_at = now(),
    updated_at = now();

  return jsonb_build_object('result', 'ok', 'channel', to_jsonb(v_row));
end;
$$;

revoke all on function public.replace_notification_channel_webhook(
  uuid, uuid, integer, text, text, integer, timestamptz, uuid
) from public, anon, authenticated;
grant execute on function public.replace_notification_channel_webhook(
  uuid, uuid, integer, text, text, integer, timestamptz, uuid
) to service_role;
