-- The API prepares eligible changes from a workspace-scoped snapshot. Lock in the
-- same UUID order as label operations and recheck that snapshot before writing.
create function public.apply_policy_changes(
  p_workspace_id uuid, p_actor_id uuid, p_actor_name text, p_changes jsonb
)
returns table (id uuid, result text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  item record;
  current_policy public.policies%rowtype;
begin
  if jsonb_array_length(p_changes) not between 1 and 200 then
    raise exception 'Invalid selection';
  end if;

  -- Review settings take FOR UPDATE on the workspace before locking policies.
  perform 1 from public.workspaces as w where w.id = p_workspace_id for key share;

  perform 1 from public.workspace_memberships as m
  where m.workspace_id = p_workspace_id and m.user_id = p_actor_id
    and m.status = 'active' and m.role in ('owner', 'security_admin')
  for share;
  if not found then
    raise insufficient_privilege;
  end if;

  for item in
    select change.* from jsonb_to_recordset(p_changes) as change(
      id uuid, expected_status text, expected_at timestamptz, check_revision boolean,
      target text, event text, activity text
    ) order by change.id
  loop
    id := item.id;
    begin
      select p.* into current_policy from public.policies as p
      where p.workspace_id = p_workspace_id and p.id = item.id
      for update;

      if not found then
        result := 'not_found';
      elsif not item.check_revision and current_policy.status = item.target then
        result := 'unchanged';
      elsif current_policy.updated_at is distinct from item.expected_at
         or current_policy.status is distinct from item.expected_status then
        result := 'changed_since_read';
      else
        -- audit_capture_policies runs for each write. A failed audit rolls back
        -- the write and its history together inside this item's subtransaction.
        if item.target is null then
          delete from public.policies as p
          where p.workspace_id = p_workspace_id and p.id = item.id;
        else
          update public.policies as p set status = item.target, updated_at = clock_timestamp()
          where p.workspace_id = p_workspace_id and p.id = item.id;
          insert into public.policy_approval_events(
            workspace_id, policy_id, policy_name, policy_version, action, actor_id, actor_name
          ) values (
            p_workspace_id, item.id, current_policy.name, current_policy.version,
            item.event, p_actor_id, p_actor_name
          );
        end if;
        if item.activity is not null then
          insert into public.policy_activity(
            workspace_id, owner_id, policy_id, policy_name, activity_type
          ) values (p_workspace_id, p_actor_id, item.id, current_policy.name, item.activity);
        end if;
        result := 'changed';
      end if;
    exception when others then
      raise warning 'Bulk policy change failed (SQLSTATE %)', sqlstate;
      result := 'failed';
    end;
    return next;
  end loop;
end;
$$;

revoke all on function public.apply_policy_changes(uuid, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.apply_policy_changes(uuid, uuid, text, jsonb) to service_role;
