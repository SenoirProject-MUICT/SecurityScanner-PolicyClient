-- KAN-122 (B3): Announcements for a workspace and for the whole server.
--
-- Builds on origin/main only (does not depend on 20270122–20270124).
-- - public.announcements: workspace_id is null for server-wide (platform owner) announcements.
--   Only the service role writes. Active members read their own workspaces' rows and server-wide
--   rows; removed members and outsiders get nothing.
-- - public.announcement_receipts: append-only per (announcement_id, announcement_version, user_id).
--   Only the service role writes (via acknowledge_announcement). Authenticated users may SELECT
--   only their own rows.
-- - One Important announcement at a time per scope (each workspace, plus one platform-wide),
--   enforced under a per-scope advisory transaction lock so concurrent writes serialize safely.
-- - Audit triggers write announcement.created/edited/ended/deleted without any announcement text
--   (no headline, details, or link_url). Workspace announcements log to workspace_audit_log;
--   server-wide announcements log to platform_audit_log (area = 'announcements').

create table public.announcements (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces(id) on delete cascade,
  level text not null check (level in ('normal', 'important')),
  headline text not null check (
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
  ),
  details text not null default '' check (
    char_length(details) <= 1000
    and details !~ E'[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]'
    and details !~ E'[\\u061c\\u200b\\u200c\\u200e\\u200f\\u202a-\\u202e\\u2060\\u2066-\\u2069\\ufeff]'
    and regexp_replace(
      details,
      E'([\\u2600-\\u27bf\\u2b50-\\u2b55\\U0001f000-\\U0001faff]\\ufe0f?)\\u200d(?=[\\u2600-\\u27bf\\u2b50-\\u2b55\\U0001f000-\\U0001faff])',
      '',
      'g'
    ) !~ E'\\u200d'
  ),
  link_url text check (
    link_url is null
    or (
      char_length(link_url) <= 2048
      and link_url ~ E'^https://[^/?#@[:space:]\\\\]+($|[/?#])'
      and link_url !~ E'[\\x01-\\x1f\\x7f[:space:]\\\\]'
      and link_url !~ E'[\\u061c\\u200b-\\u200f\\u202a-\\u202e\\u2060\\u2066-\\u2069\\ufeff]'
    )
  ),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  ended_at timestamptz,
  version integer not null default 1 check (version >= 1),
  created_by uuid references auth.users(id) on delete set null,
  created_by_name text not null check (
    char_length(created_by_name) <= 120
    and created_by_name !~ E'[\\u061c\\u200b\\u200c\\u200e\\u200f\\u202a-\\u202e\\u2060\\u2066-\\u2069\\ufeff]'
    and regexp_replace(
      created_by_name,
      E'([\\u2600-\\u27bf\\u2b50-\\u2b55\\U0001f000-\\U0001faff]\\ufe0f?)\\u200d(?=[\\u2600-\\u27bf\\u2b50-\\u2b55\\U0001f000-\\U0001faff])',
      '',
      'g'
    ) !~ E'\\u200d'
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  constraint announcements_window_valid check (ends_at > starts_at),
  constraint announcements_important_max_14_days check (
    level <> 'important' or ends_at <= starts_at + interval '14 days'
  )
);

create index announcements_scope_window_idx
  on public.announcements (workspace_id, starts_at desc, ends_at desc)
  where ended_at is null;
create index announcements_important_active_idx
  on public.announcements (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), starts_at, ends_at)
  where level = 'important' and ended_at is null;
create index announcements_workspace_history_idx
  on public.announcements (workspace_id, created_at desc, id desc);

create table public.announcement_receipts (
  id uuid primary key default gen_random_uuid(),
  announcement_id uuid not null references public.announcements(id) on delete cascade,
  announcement_version integer not null check (announcement_version >= 1),
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (action in ('dismissed', 'confirmed')),
  acknowledged_at timestamptz not null default now(),
  constraint announcement_receipts_unique unique (announcement_id, announcement_version, user_id)
);

create index announcement_receipts_user_idx
  on public.announcement_receipts (user_id, announcement_id, announcement_version desc);
create index announcement_receipts_announcement_idx
  on public.announcement_receipts (announcement_id, announcement_version desc);

create function public.is_platform_owner_session()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.platform_setup
    where singleton and owner_id = (select auth.uid())
  );
$$;

revoke all on function public.is_platform_owner_session() from public, anon;
grant execute on function public.is_platform_owner_session() to authenticated;

alter table public.announcements enable row level security;
revoke all on table public.announcements from public, anon, authenticated, service_role;
grant select on table public.announcements to authenticated;
grant select, insert, update, delete on table public.announcements to service_role;

create policy "Members read own workspace and platform announcements"
  on public.announcements
  for select to authenticated
  using (
    (
      workspace_id is null
      and (select auth.uid()) is not null
      and (starts_at <= now() or public.is_platform_owner_session())
    )
    or exists (
      select 1
      from public.workspace_memberships membership
      where membership.workspace_id = announcements.workspace_id
        and membership.user_id = (select auth.uid())
        and membership.status = 'active'
        and (announcements.starts_at <= now() or membership.role = 'owner')
    )
  );

alter table public.announcement_receipts enable row level security;
revoke all on table public.announcement_receipts from public, anon, authenticated, service_role;
grant select on table public.announcement_receipts to authenticated;
grant select, insert on table public.announcement_receipts to service_role;

create policy "Users read own announcement receipts"
  on public.announcement_receipts
  for select to authenticated
  using (
    user_id = (select auth.uid())
    and exists (
      select 1
      from public.announcements a
      where a.id = announcement_receipts.announcement_id
        and (
          a.workspace_id is null
          or exists (
            select 1
            from public.workspace_memberships membership
            where membership.workspace_id = a.workspace_id
              and membership.user_id = (select auth.uid())
              and membership.status = 'active'
          )
        )
    )
  );

-- Enforce immutability of scope/identity, version stepping, and one Important per scope at a time.
create function public.enforce_announcement_rules()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- Allow FK ON DELETE SET NULL when an author's account is removed.
    if pg_trigger_depth() > 1
      and (to_jsonb(new) - 'created_by' - 'updated_by')
        = (to_jsonb(old) - 'created_by' - 'updated_by')
    then
      return new;
    end if;

    if new.id is distinct from old.id
      or new.workspace_id is distinct from old.workspace_id
      or new.created_at is distinct from old.created_at
    then
      raise exception 'Announcement identity and scope cannot change.'
        using errcode = 'check_violation';
    end if;

    if new.created_by is distinct from old.created_by
      and new.headline is not distinct from old.headline
      and new.details is not distinct from old.details
      and new.link_url is not distinct from old.link_url
      and new.version is not distinct from old.version
    then
      raise exception 'Announcement author changes only with content or version.'
        using errcode = 'check_violation';
    end if;

    if new.version < old.version then
      raise exception 'Announcement version cannot decrease.'
        using errcode = 'check_violation';
    end if;

    if new.version > old.version + 1 then
      raise exception 'Announcement version must increment by 1.'
        using errcode = 'check_violation';
    end if;

    new.updated_at := now();
  elsif new.version <> 1 then
    raise exception 'New announcements must start at version 1.'
      using errcode = 'check_violation';
  end if;

  if tg_op = 'INSERT' and new.workspace_id is not null and new.ended_at is null then
    perform pg_advisory_xact_lock(
      hashtextextended('zentra.announcements:' || new.workspace_id::text, 0)
    );
    if (
      select count(*)
      from public.announcements a
      where a.workspace_id = new.workspace_id
        and a.ended_at is null
        and a.ends_at > now()
    ) >= 20 then
      raise exception 'This workspace already has 20 active or scheduled announcements.'
        using errcode = 'program_limit_exceeded';
    end if;
  end if;

  if new.level = 'important' and new.ended_at is null then
    perform pg_advisory_xact_lock(
      hashtextextended('zentra.announcements:' || coalesce(new.workspace_id::text, 'platform'), 0)
    );
    if exists (
      select 1
      from public.announcements a
      where a.id is distinct from new.id
        and a.level = 'important'
        and a.ended_at is null
        and a.workspace_id is not distinct from new.workspace_id
        and tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(new.starts_at, new.ends_at, '[)')
    ) then
      raise exception 'Another important announcement is already scheduled during this time.'
        using errcode = 'exclusion_violation';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_announcement_rules()
  from public, anon, authenticated, service_role;

create trigger enforce_announcement_rules
  before insert or update on public.announcements
  for each row execute function public.enforce_announcement_rules();

-- Built on 20270120000000_scan_again_audit.sql (origin/main).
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
      'workspace.notification_rules_changed', 'workspace.audit_started') then 'workspace'
    when p_action in (
      'announcement.created', 'announcement.edited', 'announcement.ended',
      'announcement.deleted') then 'announcements'
    when p_action = 'audit.exported' then 'audit'
  end;
$$;

-- Built on 20270119000000_password_reset.sql (origin/main).
alter table public.platform_audit_log drop constraint platform_audit_log_area_check;
alter table public.platform_audit_log add constraint platform_audit_log_area_check check (
  area in ('update', 'github', 'limits', 'flags', 'maintenance', 'owner', 'scanner', 'email',
           'accounts', 'announcements'));

-- Records create, edit, end now and delete without any announcement text.
create function public.audit_announcement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_id uuid;
  v_scope text;
  v_action text;
  v_details jsonb;
  v_changed text[];
begin
  if tg_op = 'INSERT' then
    v_workspace_id := new.workspace_id;
    v_id := new.id;
    v_scope := case when v_workspace_id is null then 'platform' else 'workspace' end;
    v_action := 'announcement.created';
    v_details := jsonb_build_object(
      'scope', v_scope,
      'level', new.level,
      'version', new.version,
      'has_link', new.link_url is not null,
      'starts_at', new.starts_at,
      'ends_at', new.ends_at
    );
  elsif tg_op = 'UPDATE' then
    -- Skip FK ON DELETE SET NULL when an author's account is removed.
    if pg_trigger_depth() > 1
      and (to_jsonb(new) - 'created_by' - 'updated_by')
        = (to_jsonb(old) - 'created_by' - 'updated_by')
    then
      return new;
    end if;

    v_workspace_id := new.workspace_id;
    v_id := new.id;
    v_scope := case when v_workspace_id is null then 'platform' else 'workspace' end;

    if old.ended_at is null and new.ended_at is not null then
      v_action := 'announcement.ended';
      v_details := jsonb_build_object(
        'scope', v_scope,
        'level', new.level,
        'version', new.version,
        'ended_at', new.ended_at
      );
    else
      v_changed := array_remove(array[
        case when new.level is distinct from old.level then 'level' end,
        case when new.headline is distinct from old.headline then 'headline' end,
        case when new.details is distinct from old.details then 'details' end,
        case when new.link_url is distinct from old.link_url then 'link_url' end,
        case when new.starts_at is distinct from old.starts_at then 'starts_at' end,
        case when new.ends_at is distinct from old.ends_at then 'ends_at' end,
        case when new.version is distinct from old.version then 'version' end
      ], null);
      if coalesce(array_length(v_changed, 1), 0) = 0 then
        return new;
      end if;
      v_action := 'announcement.edited';
      v_details := jsonb_build_object(
        'scope', v_scope,
        'level', new.level,
        'version', new.version,
        'reconfirm', new.version > old.version,
        'changed_fields', to_jsonb(v_changed)
      );
    end if;
  else
    v_workspace_id := old.workspace_id;
    v_id := old.id;
    v_scope := case when v_workspace_id is null then 'platform' else 'workspace' end;
    v_action := 'announcement.deleted';
    v_details := jsonb_build_object(
      'scope', v_scope,
      'level', old.level,
      'version', old.version
    );
  end if;

  if v_workspace_id is not null then
    perform public.audit_capture(
      v_workspace_id,
      v_action,
      'announcement',
      v_id::text,
      '',
      v_details
    );
  else
    insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
    select
      actor.user_id,
      case
        when actor.user_id is not null then coalesce(public.platform_account_name(actor.user_id), 'Platform owner')
        when actor.kind = 'system' then 'System'
        else 'Unknown'
      end,
      'announcements',
      v_action,
      jsonb_build_object('announcementId', v_id) || v_details
    from public.audit_actor() as actor;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.audit_announcement()
  from public, anon, authenticated, service_role;

create trigger audit_announcements
  after insert or update or delete on public.announcements
  for each row execute function public.audit_announcement();

-- Atomic, idempotent close/confirm for the current announcement version.
create function public.acknowledge_announcement(
  p_announcement_id uuid,
  p_user_id uuid,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.announcements%rowtype;
  v_role text;
  v_action text;
  v_receipt public.announcement_receipts%rowtype;
begin
  if p_expected_version is null or p_expected_version < 1 then
    return jsonb_build_object('result', 'invalid_version');
  end if;

  select * into v_row
  from public.announcements
  where id = p_announcement_id
  for share;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_row.workspace_id is not null then
    perform 1 from public.workspaces where id = v_row.workspace_id for key share;
    select role into v_role
    from public.workspace_memberships
    where workspace_id = v_row.workspace_id
      and user_id = p_user_id
      and status = 'active'
    for share;
    if not found then
      return jsonb_build_object('result', 'not_found');
    end if;
    if v_row.starts_at > now() and v_role <> 'owner' then
      return jsonb_build_object('result', 'not_found');
    end if;
  elsif v_row.starts_at > now() and not exists (
    select 1
    from public.platform_setup
    where singleton and owner_id = p_user_id
  ) then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_row.ended_at is not null or v_row.starts_at > now() or v_row.ends_at <= now() then
    return jsonb_build_object('result', 'not_active');
  end if;

  if v_row.version <> p_expected_version then
    return jsonb_build_object(
      'result', 'version_conflict',
      'current_version', v_row.version
    );
  end if;

  v_action := case when v_row.level = 'important' then 'confirmed' else 'dismissed' end;

  insert into public.announcement_receipts (
    announcement_id, announcement_version, user_id, action
  ) values (
    v_row.id, v_row.version, p_user_id, v_action
  )
  on conflict (announcement_id, announcement_version, user_id) do nothing
  returning * into v_receipt;

  if found then
    return jsonb_build_object(
      'result', 'recorded',
      'action', v_receipt.action,
      'version', v_receipt.announcement_version,
      'acknowledged_at', v_receipt.acknowledged_at
    );
  end if;

  select * into v_receipt
  from public.announcement_receipts
  where announcement_id = v_row.id
    and announcement_version = v_row.version
    and user_id = p_user_id;

  return jsonb_build_object(
    'result', 'already_recorded',
    'action', v_receipt.action,
    'version', v_receipt.announcement_version,
    'acknowledged_at', v_receipt.acknowledged_at
  );
end;
$$;

revoke all on function public.acknowledge_announcement(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.acknowledge_announcement(uuid, uuid, integer)
  to service_role;

-- Recipient counts for platform-owner numbers (never returns names or user IDs).
create function public.count_announcement_recipients(p_workspace_id uuid default null)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_workspace_id is null then (
      select count(*)::integer
      from auth.users
      where deleted_at is null
        and (banned_until is null or banned_until <= now())
    )
    else (
      select count(*)::integer
      from public.workspace_memberships
      where workspace_id = p_workspace_id
        and status = 'active'
    )
  end;
$$;

revoke all on function public.count_announcement_recipients(uuid)
  from public, anon, authenticated;
grant execute on function public.count_announcement_recipients(uuid)
  to service_role;

-- Keyset-paginated active account IDs for platform announcement bell notifications.
create function public.list_platform_announcement_recipient_ids(
  p_after uuid default null,
  p_limit integer default 1000
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id
  from auth.users
  where deleted_at is null
    and (banned_until is null or banned_until <= now())
    and (p_after is null or id > p_after)
  order by id
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000);
$$;

revoke all on function public.list_platform_announcement_recipient_ids(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.list_platform_announcement_recipient_ids(uuid, integer)
  to service_role;

-- Partial index for scoped deletion of bell notifications belonging to one announcement.
create index notifications_announcement_id_idx
  on public.notifications ((data ->> 'announcement_id'))
  where type in ('app.announcement', 'workspace.announcement');

-- Removes bell notifications belonging to a deleted announcement without touching notification services.
create function public.delete_announcement_notifications(
  p_announcement_id uuid,
  p_workspace_id uuid default null
)
returns integer
language sql
security definer
set search_path = ''
as $$
  with removed as (
    delete from public.notifications
    where (
        (p_workspace_id is null and type = 'app.announcement' and workspace_id is null)
        or (
          p_workspace_id is not null
          and type = 'workspace.announcement'
          and workspace_id = p_workspace_id
        )
      )
      and data ->> 'announcement_id' = p_announcement_id::text
    returning 1
  )
  select count(*)::integer from removed;
$$;

revoke all on function public.delete_announcement_notifications(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.delete_announcement_notifications(uuid, uuid)
  to service_role;
