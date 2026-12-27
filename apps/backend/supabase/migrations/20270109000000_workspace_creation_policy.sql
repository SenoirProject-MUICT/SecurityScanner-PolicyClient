-- Who may register, and who may create a workspace.
-- Upgrades keep registration open: it is stored as on, and a server with no stored row is open too.
-- A setting that cannot be read is an error here, so the API treats it as closed.
insert into public.feature_flags (key, enabled) values ('openRegistration', true)
on conflict (key) do nothing;

create function public.can_create_workspace(p_user_id uuid) returns boolean
language sql stable set search_path = ''
as $$
  select exists (select 1 from public.platform_setup where singleton and owner_id = p_user_id)
    or coalesce(
      (select enabled from public.feature_flags where key = 'openRegistration'), true
    )
    or coalesce(
      (select enabled from public.feature_flags where key = 'allowWorkspaceCreationWhenClosed'), false
    );
$$;

-- The workspace and its owner membership are written together or not at all.
create function public.create_workspace(
  p_user_id uuid, p_email text, p_display_name text, p_name text
) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  first_workspace boolean;
  created public.workspaces%rowtype;
begin
  -- Settings changes and ownership claims hold this row for update: wait, then read their result.
  perform 1 from public.platform_setup where singleton for share;
  if not public.can_create_workspace(p_user_id) then
    return jsonb_build_object('result', 'closed');
  end if;

  first_workspace := not exists (
    select 1 from public.workspace_memberships
    where user_id = p_user_id and status = 'active' and is_default
  );
  insert into public.workspaces (name, created_by) values (p_name, p_user_id)
  returning * into created;
  insert into public.workspace_memberships
    (workspace_id, user_id, email, display_name, role, status, is_default)
  values (
    created.id, p_user_id, lower(btrim(p_email)), p_display_name, 'owner', 'active', first_workspace
  );

  return jsonb_build_object(
    'result', 'created', 'workspaceId', created.id, 'name', created.name,
    'isDefault', first_workspace
  );
end;
$$;

revoke execute on function
  public.can_create_workspace(uuid),
  public.create_workspace(uuid, text, text, text)
from public, anon, authenticated;
grant execute on function
  public.can_create_workspace(uuid),
  public.create_workspace(uuid, text, text, text)
to service_role;
