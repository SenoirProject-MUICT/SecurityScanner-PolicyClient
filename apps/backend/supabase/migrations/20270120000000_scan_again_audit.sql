-- "Scan again" on a pull request is recorded in the workspace audit log as
-- "scanner.rerun_requested", under Scanner, in two steps because GitHub does the work. Both
-- functions are replaced with that action added; their privileges stay.
-- "member.invite_rotated" is kept in the list so that this does not undo the invite-link migration.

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
    when p_action = 'audit.exported' then 'audit'
  end;
$$;

create or replace function public.record_audit_event(
  p_workspace_id uuid,
  p_action text,
  p_target_type text,
  p_target_id text default null,
  p_target_label text default '',
  p_details jsonb default '{}',
  p_outcome text default 'succeeded',
  p_operation_id uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_two_steps boolean := p_action in (
    'pull_request.merged', 'pull_request.closed', 'pull_request.reopened', 'scanner.setup_pr_opened',
    'scanner.rerun_requested');
begin
  if not v_two_steps
    and p_action not in (
      'join_code.revealed', 'audit.exported', 'github.app_created', 'policy.exported')
  then
    raise exception 'The server cannot record this action.' using errcode = 'check_violation';
  end if;
  if v_two_steps is distinct from (p_operation_id is not null)
    or (not v_two_steps and p_outcome is distinct from 'succeeded')
  then
    raise exception 'This action and its outcome do not match.' using errcode = 'check_violation';
  end if;
  if v_two_steps and p_outcome is distinct from 'started' and not exists (
    select 1 from public.workspace_audit_log
    where operation_id = p_operation_id and outcome = 'started'
      and workspace_id = p_workspace_id and action = p_action
  ) then
    raise exception 'This operation was never started.' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.workspaces where id = p_workspace_id) then
    raise exception 'The workspace does not exist.' using errcode = 'check_violation';
  end if;
  return public.audit_record(
    p_workspace_id, p_action, p_target_type, p_target_id, p_target_label, p_details,
    p_outcome, p_operation_id);
end;
$$;

-- Every member sees on a pull request who asked for a scan again, but the log itself stays closed:
-- the server may read only these three values, of accepted requests, for one pull request.
create function public.scan_rerun_requesters(p_workspace_id uuid, p_request_id uuid)
returns table (run_id bigint, attempt integer, actor_name text)
language sql stable security definer
set search_path = ''
as $$
  select (entry.details ->> 'run_id')::bigint, (entry.details ->> 'attempt')::integer, entry.actor_name
  from public.workspace_audit_log as entry
  where entry.workspace_id = p_workspace_id
    and entry.category = 'scanner'
    and entry.action = 'scanner.rerun_requested'
    and entry.outcome = 'succeeded'
    and entry.target_id = p_request_id::text
  order by entry.id;
$$;

revoke all on function public.scan_rerun_requesters(uuid, uuid) from public, anon, authenticated;
grant execute on function public.scan_rerun_requesters(uuid, uuid) to service_role;
