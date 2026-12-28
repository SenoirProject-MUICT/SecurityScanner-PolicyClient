-- Ownership transfer locks the workspace row first, matching enforce_workspace_owner() and the
-- other membership functions so concurrent changes on the same workspace cannot deadlock.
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
  -- Serialize concurrent transfers and owner changes in the same lock order as other functions.
  perform 1 from public.workspaces where id = p_workspace_id for update;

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
