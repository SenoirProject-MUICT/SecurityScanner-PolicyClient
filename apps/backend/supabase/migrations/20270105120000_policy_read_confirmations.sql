-- Policy read confirmations ("I have read this", KAN-79).
--
-- Adds two columns to public.policies and the public.policy_read_confirmations table.
-- - read_confirmation_required: toggled by an Owner or security admin (audited).
-- - read_confirmation_version: tracks the policy version when name or description last changed.
--   Changing labels, severity, dates, status, or read_confirmation_required leaves it unchanged so
--   members are not asked to re-confirm.
-- - policy_read_confirmations: append-only per (policy_id, policy_version, user_id). Browser roles
--   may only SELECT their own rows in workspaces where they are active members; all writes go
--   through the service-role confirm_policy_read RPC.
-- - audit_category is replaced based on PR #306 (20270103050000_policy_export_audit.sql), keeping
--   'policy.exported' alongside the two new read-confirmation actions.

alter table public.policies
  add column if not exists read_confirmation_required boolean not null default false,
  add column if not exists read_confirmation_version integer not null default 1
    check (read_confirmation_version >= 1);

-- Keep read_confirmation_required and read_confirmation_version out of the material-content check
-- so toggling the setting or updating the confirmation version does not require bumping version or
-- reopening approval.
create or replace function public.enforce_policy_version_bump()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- What may change without a new version. Every other column is what an approval covers.
  v_bookkeeping constant text[] := array[
    'labels', 'status', 'version', 'updated_at', 'submitted_by', 'submitted_at', 'owner_id',
    'read_confirmation_required', 'read_confirmation_version'
  ];
  v_content_changed boolean;
  v_review_enabled boolean;
begin
  if new.version < 1 then
    raise exception 'Policy version must be at least 1.' using errcode = 'check_violation';
  end if;

  if new.version < old.version then
    raise exception 'Policy version cannot decrease.' using errcode = 'check_violation';
  end if;

  if new.version > old.version + 1 then
    raise exception 'Policy version must increment by 1.' using errcode = 'check_violation';
  end if;

  v_content_changed := (to_jsonb(new) - v_bookkeeping) is distinct from (to_jsonb(old) - v_bookkeeping);

  if v_content_changed and new.version = old.version then
    raise exception 'Material policy changes must increment policies.version.'
      using errcode = 'check_violation';
  end if;

  if new.version = old.version and new.status is distinct from old.status
    and array(select unnest(new.labels) order by 1) is distinct from array(select unnest(old.labels) order by 1)
  then
    raise exception 'Labels and status cannot change together without a new policy version.'
      using errcode = 'check_violation';
  end if;

  if v_content_changed and old.status in ('active', 'inactive') and new.status in ('active', 'inactive') then
    -- The share lock waits for a setting change that is still in progress.
    select workspace.policy_review_enabled into v_review_enabled
    from public.workspaces workspace where workspace.id = new.workspace_id for share;
    if coalesce(v_review_enabled, false) then
      raise exception 'A changed policy has to be approved again.' using errcode = 'check_violation';
    end if;
  end if;

  return new;
end;
$$;

-- Align existing policies before installing the guard trigger.
drop trigger if exists sync_policy_read_confirmation_version on public.policies;
update public.policies
set read_confirmation_version = version
where read_confirmation_version <> version;

-- Only name or description changes advance read_confirmation_version (to the new policy version).
-- Runs after enforce_policy_version_bump (alphabetical trigger order: 'e' < 's').
create or replace function public.sync_policy_read_confirmation_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.read_confirmation_version := new.version;
    return new;
  end if;

  if new.name is distinct from old.name
    or coalesce(new.description, '') is distinct from coalesce(old.description, '')
  then
    new.read_confirmation_version := new.version;
  else
    new.read_confirmation_version := old.read_confirmation_version;
  end if;

  return new;
end;
$$;
revoke all on function public.sync_policy_read_confirmation_version()
  from public, anon, authenticated;

create trigger sync_policy_read_confirmation_version
  before insert or update on public.policies
  for each row execute function public.sync_policy_read_confirmation_version();

create table if not exists public.policy_read_confirmations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  policy_id uuid not null,
  policy_version integer not null check (policy_version >= 1),
  user_id uuid not null references auth.users(id) on delete cascade,
  confirmed_at timestamptz not null default now(),
  constraint policy_read_confirmations_unique unique (policy_id, policy_version, user_id),
  constraint policy_read_confirmations_policy_fk
    foreign key (policy_id, workspace_id) references public.policies(id, workspace_id)
    on delete cascade
);

create index if not exists policy_read_confirmations_workspace_user_idx
  on public.policy_read_confirmations (workspace_id, user_id, policy_id, policy_version desc);
create index if not exists policy_read_confirmations_workspace_policy_idx
  on public.policy_read_confirmations (workspace_id, policy_id, policy_version desc);

alter table public.policy_read_confirmations enable row level security;
revoke all on table public.policy_read_confirmations
  from public, anon, authenticated, service_role;
grant select on table public.policy_read_confirmations to authenticated;
grant select, insert on table public.policy_read_confirmations to service_role;

drop policy if exists "Members read own read confirmations" on public.policy_read_confirmations;
create policy "Members read own read confirmations"
  on public.policy_read_confirmations
  for select to authenticated
  using (
    user_id = (select auth.uid())
    and exists (
      select 1
      from public.workspace_memberships membership
      where membership.workspace_id = policy_read_confirmations.workspace_id
        and membership.user_id = (select auth.uid())
        and membership.status = 'active'
    )
  );

-- Record the caller's own read confirmation atomically against the current version.
create or replace function public.confirm_policy_read(
  p_workspace_id uuid,
  p_policy_id uuid,
  p_user_id uuid,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_policy record;
  v_row public.policy_read_confirmations%rowtype;
begin
  if p_expected_version is null or p_expected_version < 1 then
    return jsonb_build_object('result', 'invalid_version');
  end if;

  -- Lock the workspace row first, matching the repository lock order.
  perform 1 from public.workspaces where id = p_workspace_id for key share;

  -- Lock active membership row for share so removal cannot race past the check.
  perform 1
  from public.workspace_memberships
  where workspace_id = p_workspace_id
    and user_id = p_user_id
    and status = 'active'
  for share;
  if not found then
    return jsonb_build_object('result', 'not_a_member');
  end if;

  -- Lock policy row for share so a concurrent text edit, turn-off, or toggle cannot race past.
  select id, workspace_id, status, read_confirmation_required, read_confirmation_version
  into v_policy
  from public.policies
  where id = p_policy_id and workspace_id = p_workspace_id
  for share;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if not v_policy.read_confirmation_required then
    return jsonb_build_object('result', 'not_required');
  end if;

  if v_policy.status <> 'active' then
    return jsonb_build_object('result', 'not_active');
  end if;

  if v_policy.read_confirmation_version <> p_expected_version then
    return jsonb_build_object(
      'result', 'version_conflict',
      'current_version', v_policy.read_confirmation_version
    );
  end if;

  insert into public.policy_read_confirmations (
    workspace_id, policy_id, policy_version, user_id
  ) values (
    p_workspace_id, p_policy_id, v_policy.read_confirmation_version, p_user_id
  )
  on conflict (policy_id, policy_version, user_id) do nothing
  returning * into v_row;

  if found then
    return jsonb_build_object(
      'result', 'confirmed',
      'policy_version', v_row.policy_version,
      'confirmed_at', v_row.confirmed_at
    );
  end if;

  select * into v_row
  from public.policy_read_confirmations
  where policy_id = p_policy_id
    and policy_version = v_policy.read_confirmation_version
    and user_id = p_user_id;

  return jsonb_build_object(
    'result', 'already_confirmed',
    'policy_version', v_row.policy_version,
    'confirmed_at', v_row.confirmed_at
  );
end;
$$;
revoke all on function public.confirm_policy_read(uuid, uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.confirm_policy_read(uuid, uuid, uuid, integer)
  to service_role;

-- Built on PR #306 (20270103050000_policy_export_audit.sql), keeping 'policy.exported'.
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
      'member.invited', 'member.invite_cancelled', 'member.joined', 'member.invite_declined',
      'member.role_changed', 'member.disabled', 'member.enabled', 'member.removed', 'member.left',
      'member.ownership_transferred', 'member.account_relinked', 'member.renamed') then 'members'
    when p_action in ('join_code.created', 'join_code.revealed', 'join_code.revoked') then 'join_codes'
    when p_action in ('api_key.created', 'api_key.revoked') then 'api_keys'
    when p_action in (
      'github.connected', 'github.disconnected', 'github.repository_linked',
      'github.repository_unlinked', 'github.app_created', 'github.suspended', 'github.unsuspended',
      'repository.history_deleted') then 'github'
    when p_action in (
      'scanner.setup_pr_opened', 'scanner.trust_changed', 'scanner.settings_changed') then 'scanner'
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
    when p_action = 'audit.exported' then 'audit'
  end;
$$;

-- Record turning read confirmations on or off in the workspace audit log.
create function public.audit_policy_read_confirmation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.workspace_id is not null
    and new.read_confirmation_required is distinct from old.read_confirmation_required
  then
    perform public.audit_record(
      new.workspace_id,
      case when new.read_confirmation_required
        then 'policy.read_confirmation_turned_on'
        else 'policy.read_confirmation_turned_off'
      end,
      'policy',
      new.id::text,
      left(new.name, 200),
      jsonb_build_object(
        'before', jsonb_build_object('read_confirmation_required', old.read_confirmation_required),
        'after', jsonb_build_object('read_confirmation_required', new.read_confirmation_required),
        'read_confirmation_version', new.read_confirmation_version
      )
    );
  end if;
  return null;
end;
$$;
revoke all on function public.audit_policy_read_confirmation()
  from public, anon, authenticated, service_role;

create trigger audit_capture_policy_read_confirmation
  after update of read_confirmation_required on public.policies
  for each row execute function public.audit_policy_read_confirmation();
