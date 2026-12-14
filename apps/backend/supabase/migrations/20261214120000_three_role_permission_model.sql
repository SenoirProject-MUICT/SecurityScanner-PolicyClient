-- Three-role permission model: owner > security_admin > reviewer.
--
-- The existing 'admin' role becomes 'security_admin' and 'member' becomes
-- 'reviewer'. Each workspace's creator becomes its single 'owner' (the
-- earliest-created active security_admin when the creator has no active
-- membership). The old "keep at least one active admin" trigger becomes
-- "the owner cannot be removed or demoted" plus a partial unique index that
-- allows exactly one active owner per workspace. Ownership moves only through
-- transfer_workspace_ownership(), which flips the old owner and promotes the
-- new one inside a single transaction.
--
-- This file must apply to an empty database and to one seeded with
-- admins/members. It references only public and auth schemas (the migration
-- CI job runs without the Supabase storage schema).

-- 1) The last-admin trigger must not fire while stored roles are rewritten.
drop trigger if exists enforce_workspace_last_admin on public.workspace_memberships;
drop function if exists public.enforce_workspace_last_admin();

-- 2) Allow the new role names while the data is rewritten.
alter table public.workspace_memberships drop constraint if exists workspace_memberships_role_check;

update public.workspace_memberships set role = 'security_admin', updated_at = now() where role = 'admin';
update public.workspace_memberships set role = 'reviewer', updated_at = now() where role = 'member';

-- 3) The workspace creator becomes the owner of their workspace.
update public.workspace_memberships membership
set role = 'owner', updated_at = now()
from public.workspaces workspace
where workspace.id = membership.workspace_id
  and workspace.created_by is not null
  and membership.user_id = workspace.created_by
  and membership.status = 'active';

-- Workspaces whose creator has no active membership (or none at all): the
-- earliest-created active security_admin becomes the owner. Workspaces that
-- lost every membership stay as they are; nothing can manage them either way.
update public.workspace_memberships membership
set role = 'owner', updated_at = now()
where membership.status = 'active'
  and membership.role = 'security_admin'
  and not exists (
    select 1
    from public.workspace_memberships existing
    where existing.workspace_id = membership.workspace_id
      and existing.role = 'owner'
  )
  and membership.id = (
    select candidate.id
    from public.workspace_memberships candidate
    where candidate.workspace_id = membership.workspace_id
      and candidate.role = 'security_admin'
      and candidate.status = 'active'
    order by candidate.created_at, candidate.id
    limit 1
  );

-- 4) The new role vocabulary, and the default role new members join with.
alter table public.workspace_memberships add constraint workspace_memberships_role_check
  check (role in ('owner', 'security_admin', 'reviewer'));
alter table public.workspace_memberships alter column role set default 'reviewer';

-- 5) Exactly one active owner per workspace, even under concurrent writes.
create unique index if not exists workspace_memberships_one_owner_per_workspace_idx
  on public.workspace_memberships (workspace_id) where role = 'owner' and status = 'active';

-- 6) The owner cannot be removed, demoted, disabled, or moved until ownership
-- is transferred. transfer_workspace_ownership() is the only writer allowed to
-- demote an owner: it names the workspace in the transaction-local setting
-- 'policydesk.ownership_transfer' and promotes the new owner in the same
-- transaction, so a failure can never leave the workspace without one.
create or replace function public.enforce_workspace_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'owner' and old.status = 'active' and (
    tg_op = 'DELETE'
    or new.role <> 'owner'
    or new.status <> 'active'
    or new.workspace_id <> old.workspace_id
  ) then
    -- Allow deletes cascading from Auth user deletion.
    if tg_op = 'DELETE'
      and old.user_id is not null
      and not exists (select 1 from auth.users where id = old.user_id)
    then
      return old;
    end if;

    if coalesce(current_setting('policydesk.ownership_transfer', true), '') = old.workspace_id::text then
      return case when tg_op = 'DELETE' then old else new end;
    end if;

    -- Lock the parent workspace row so concurrent owner mutations serialize per workspace.
    -- If the workspace row is already gone, this delete is cascading from workspace deletion.
    perform 1 from public.workspaces where id = old.workspace_id for update;
    if not found then
      return old;
    end if;

    raise exception 'The workspace owner cannot be removed or demoted. Transfer ownership first.'
      using errcode = 'check_violation';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists enforce_workspace_owner on public.workspace_memberships;
create trigger enforce_workspace_owner
  before update of role, status, workspace_id or delete on public.workspace_memberships
  for each row execute function public.enforce_workspace_owner();

-- 7) Ownership transfer: one transaction, two rows. The actor must be the
-- active owner; the target must be an active security_admin of the same
-- workspace. The old owner becomes a security_admin.
create or replace function public.transfer_workspace_ownership(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_target_member_id uuid
)
returns public.workspace_memberships
language plpgsql
set search_path = ''
as $$
declare
  v_actor public.workspace_memberships%rowtype;
  v_target public.workspace_memberships%rowtype;
  v_result public.workspace_memberships%rowtype;
begin
  select * into v_actor
  from public.workspace_memberships
  where workspace_id = p_workspace_id and user_id = p_actor_id
  for update;

  if not found or v_actor.role <> 'owner' or v_actor.status <> 'active' then
    raise exception 'Only the workspace owner can transfer ownership.'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_target
  from public.workspace_memberships
  where id = p_target_member_id and workspace_id = p_workspace_id
  for update;

  if not found or v_target.role <> 'security_admin' or v_target.status <> 'active' then
    raise exception 'Ownership can only be transferred to an active security admin.'
      using errcode = 'insufficient_privilege';
  end if;
  if v_target.id = v_actor.id then
    raise exception 'You already own this workspace.' using errcode = 'insufficient_privilege';
  end if;

  -- Serialize concurrent transfers of the same workspace.
  perform 1 from public.workspaces where id = p_workspace_id for update;

  perform set_config('policydesk.ownership_transfer', p_workspace_id::text, true);

  update public.workspace_memberships
  set role = 'security_admin', updated_at = now()
  where id = v_actor.id;

  update public.workspace_memberships
  set role = 'owner', updated_at = now()
  where id = v_target.id;

  select * into v_result from public.workspace_memberships where id = v_target.id;
  return v_result;
end;
$$;
revoke all on function public.transfer_workspace_ownership(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.transfer_workspace_ownership(uuid, uuid, uuid) to service_role;

-- 8) The policy-review setting is owner-only now.
create or replace function public.set_workspace_policy_review(p_workspace_id uuid, p_enabled boolean, p_actor_id uuid, p_actor_name text)
returns integer language plpgsql set search_path = '' as $$
declare
  was_enabled boolean;
  returned_count integer := 0;
begin
  if not exists (
    select 1 from public.workspace_memberships membership
    where membership.workspace_id = p_workspace_id and membership.user_id = p_actor_id
      and membership.role = 'owner' and membership.status = 'active'
  ) then
    raise exception 'Only the workspace owner can change policy review.' using errcode = 'insufficient_privilege';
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
