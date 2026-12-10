-- Only the API writes policy labels and policy activity, after checking workspace membership
-- and applying label rules. Workspace members can still read both tables directly.
revoke insert, update, delete on table public.policy_labels from anon, authenticated;
drop policy if exists "Workspace members can create policy labels" on public.policy_labels;
drop policy if exists "Workspace members can update policy labels" on public.policy_labels;
drop policy if exists "Workspace members can delete policy labels" on public.policy_labels;

revoke insert, update, delete on table public.policy_activity from anon, authenticated;
drop policy if exists "Workspace members can create policy activity" on public.policy_activity;

-- Renames a workspace label and updates matching policies in a single transaction,
-- deduplicating any policy label list that already contains the new name.
create or replace function public.rename_policy_label(
  p_workspace_id uuid,
  p_label_id uuid,
  p_new_name text
)
returns setof public.policy_labels
language plpgsql
set search_path = ''
as $$
declare
  v_label public.policy_labels%rowtype;
  v_old_name text;
begin
  select *
  into v_label
  from public.policy_labels
  where id = p_label_id
    and workspace_id = p_workspace_id
  for update;

  if not found then
    return;
  end if;

  v_old_name := v_label.name;
  if v_old_name = p_new_name then
    return next v_label;
    return;
  end if;

  update public.policy_labels
  set name = p_new_name
  where id = p_label_id
    and workspace_id = p_workspace_id
  returning * into v_label;

  update public.policies
  set labels = coalesce(
    (
      select array_agg(mapped.label order by mapped.first_pos)
      from (
        select
          case when elem.label = v_old_name then p_new_name else elem.label end as label,
          min(elem.pos) as first_pos
        from unnest(public.policies.labels) with ordinality as elem(label, pos)
        group by 1
      ) as mapped
    ),
    '{}'::text[]
  ),
  updated_at = now()
  where workspace_id = p_workspace_id
    and labels @> array[v_old_name];

  return next v_label;
end;
$$;
revoke all on function public.rename_policy_label(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.rename_policy_label(uuid, uuid, text) to service_role;
