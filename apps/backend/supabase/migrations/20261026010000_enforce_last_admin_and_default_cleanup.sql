-- Clear stale default flags on inactive memberships so re-activation does not
-- collide with workspace_memberships_one_default_per_user_idx.
update public.workspace_memberships
set is_default = false
where status <> 'active' and is_default;

-- Keep at least one active admin in every workspace, even under concurrent updates or deletes.
create or replace function public.enforce_workspace_last_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'admin' and old.status = 'active' and (
    tg_op = 'DELETE'
    or new.role <> 'admin'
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

    -- Lock the parent workspace row so concurrent admin mutations serialize per workspace.
    -- If the workspace row is already gone, this delete is cascading from workspace deletion.
    perform 1 from public.workspaces where id = old.workspace_id for update;
    if not found then
      return old;
    end if;

    if not exists (
      select 1
      from public.workspace_memberships
      where workspace_id = old.workspace_id
        and role = 'admin'
        and status = 'active'
        and id <> old.id
    ) then
      raise exception 'A workspace must have at least one active admin.'
        using errcode = 'check_violation';
    end if;
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists enforce_workspace_last_admin on public.workspace_memberships;
create trigger enforce_workspace_last_admin
  before update of role, status, workspace_id or delete on public.workspace_memberships
  for each row execute function public.enforce_workspace_last_admin();
