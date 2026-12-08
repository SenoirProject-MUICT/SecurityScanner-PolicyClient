-- Policy review (submit, approve, reject) is optional per workspace and off by
-- default, for new and existing workspaces.
alter table public.workspaces add column if not exists policy_review_enabled boolean not null default false;

alter table public.policy_approval_events drop constraint if exists policy_approval_events_action_check;
alter table public.policy_approval_events add constraint policy_approval_events_action_check
  check (action in ('submitted', 'approved', 'rejected', 'reopened', 'deactivated', 'reactivated', 'published', 'returned_to_draft'));

-- Content that was never approved must not go live on its own, so anything
-- waiting for review (or rejected) in a review-off workspace returns to draft.
with returned as (
  update public.policies policy
  set status = 'draft', submitted_by = null, submitted_at = null, updated_at = now()
  from public.workspaces workspace
  where workspace.id = policy.workspace_id
    and not workspace.policy_review_enabled
    and policy.status in ('pending', 'rejected')
  returning policy.workspace_id, policy.id, policy.name, policy.version
)
insert into public.policy_approval_events (workspace_id, policy_id, policy_name, policy_version, action, actor_name, note)
select workspace_id, id, name, version, 'returned_to_draft', 'Policy Desk', 'Policy review is now optional and is off for this workspace.'
from returned;

-- The API is the only writer of policies and workspaces. It checks membership,
-- applies the workspace's review setting, and then writes with the service role.
-- Without this, any member could set a policy's status through the REST gateway.
revoke insert, update on table public.policies from anon, authenticated;
drop policy if exists "Workspace members can create policies" on public.policies;
drop policy if exists "Workspace members can update policies" on public.policies;
revoke insert, update, delete on table public.workspaces from anon, authenticated;

-- A review-off workspace can never hold a policy that is waiting for review, even
-- if the setting changes while a submission is being saved.
create or replace function public.enforce_policy_review_state()
returns trigger language plpgsql set search_path = '' as $$
declare
  review_enabled boolean;
begin
  if new.status in ('pending', 'rejected') then
    -- The share lock waits for a setting change that is still in progress.
    select workspace.policy_review_enabled into review_enabled
    from public.workspaces workspace where workspace.id = new.workspace_id for share;
    if not coalesce(review_enabled, false) then
      raise exception 'Policy review is turned off for this workspace.' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists enforce_policy_review_state on public.policies;
create trigger enforce_policy_review_state before insert or update of status, workspace_id on public.policies
  for each row execute function public.enforce_policy_review_state();

-- Changes the setting and, when turning review off, returns unapproved policies
-- to draft in the same transaction. Returns how many policies were returned.
create or replace function public.set_workspace_policy_review(p_workspace_id uuid, p_enabled boolean, p_actor_id uuid, p_actor_name text)
returns integer language plpgsql set search_path = '' as $$
declare
  was_enabled boolean;
  returned_count integer := 0;
begin
  if not exists (
    select 1 from public.workspace_memberships membership
    where membership.workspace_id = p_workspace_id and membership.user_id = p_actor_id
      and membership.role = 'admin' and membership.status = 'active'
  ) then
    raise exception 'Only workspace admins can change policy review.' using errcode = 'insufficient_privilege';
  end if;

  select workspace.policy_review_enabled into was_enabled
  from public.workspaces workspace where workspace.id = p_workspace_id for update;
  if was_enabled is not distinct from p_enabled then
    return 0;
  end if;
  update public.workspaces set policy_review_enabled = p_enabled, updated_at = now() where id = p_workspace_id;

  if not p_enabled then
    with returned as (
      update public.policies
      set status = 'draft', submitted_by = null, submitted_at = null, updated_at = now()
      where workspace_id = p_workspace_id and status in ('pending', 'rejected')
      returning workspace_id, id, name, version
    )
    insert into public.policy_approval_events (workspace_id, policy_id, policy_name, policy_version, action, actor_id, actor_name, note)
    select workspace_id, id, name, version, 'returned_to_draft', p_actor_id, p_actor_name, 'Policy review was turned off.'
    from returned;
    get diagnostics returned_count = row_count;
  end if;
  return returned_count;
end;
$$;
revoke all on function public.set_workspace_policy_review(uuid, boolean, uuid, text) from public, anon, authenticated;
grant execute on function public.set_workspace_policy_review(uuid, boolean, uuid, text) to service_role;
