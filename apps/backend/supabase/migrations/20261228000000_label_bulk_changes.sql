-- Delete a label in use, merge two labels, choose a label's policies; and a save can no longer bring
-- back a name that was renamed, merged or deleted while it was being written.
--
-- One lock order for everything that writes labels, always taken in this order:
--   1. the workspace row, "for key share" (set_workspace_policy_review takes it "for update");
--   2. the workspace's label lock: exclusive to rename, merge, delete and choose policies, shared
--      to save a policy's labels;
--   3. label rows, in id order;
--   4. policy rows, in id order.
-- The label lock is an advisory lock, not the workspace row: a change of status alone locks its
-- policy and then shares the workspace row, which a stronger row lock here would deadlock with.
--
-- Every function is for the service role only; the API checks the person's role before it calls.
-- Safe to run again.

create or replace function public.lock_policy_labels(p_workspace_id uuid, p_change boolean)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_key bigint := hashtextextended('policy_labels:' || p_workspace_id::text, 0);
begin
  perform 1 from public.workspaces where id = p_workspace_id for key share;
  if p_change then
    perform pg_advisory_xact_lock(v_key);
  else
    perform pg_advisory_xact_lock_shared(v_key);
  end if;
end;
$$;

-- p_names are the labels a save adds that were in the library when the server read it. One that has
-- gone since then must not be created again; a name that was never there is simply new.
create or replace function public.require_policy_labels(p_workspace_id uuid, p_names text[])
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_gone text;
begin
  perform public.lock_policy_labels(p_workspace_id, false);

  select wanted.name into v_gone
  from unnest(p_names) as wanted(name)
  where not exists (
    select 1 from public.policy_labels label
    where label.workspace_id = p_workspace_id and lower(label.name) = lower(wanted.name)
  )
  limit 1;

  if found then
    raise exception 'A label was changed while this policy was being saved.'
      using errcode = 'check_violation', detail = v_gone;
  end if;
end;
$$;

-- Puts p_new where p_old is on every policy of the workspace, or takes p_old off when p_new is null.
-- Capitals are ignored, a name is never left twice, and the other labels keep their order.
-- The caller holds the label lock.
create or replace function public.replace_policy_label(p_workspace_id uuid, p_old text, p_new text)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_count integer;
begin
  select array_agg(locked.id) into v_ids
  from (
    select policy.id
    from public.policies policy
    where policy.workspace_id = p_workspace_id
      and exists (select 1 from unnest(policy.labels) as used(name) where lower(used.name) = lower(p_old))
    order by policy.id
    for update
  ) as locked;

  update public.policies policy
  set labels = coalesce(
        (
          select array_agg(kept.name order by kept.position)
          from (
            select distinct on (lower(mapped.name)) mapped.name, mapped.position
            from (
              select
                case when lower(used.name) = lower(p_old) then p_new else used.name end as name,
                used.position
              from unnest(policy.labels) with ordinality as used(name, position)
            ) as mapped
            where mapped.name is not null
            order by lower(mapped.name), mapped.position
          ) as kept
        ),
        '{}'::text[]
      ),
      updated_at = now()
  where policy.id = any(v_ids);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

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
  select * into v_label
  from public.policy_labels
  where id = p_label_id and workspace_id = p_workspace_id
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
  where id = p_label_id and workspace_id = p_workspace_id
  returning * into v_label;

  perform public.replace_policy_label(p_workspace_id, v_old_name, p_new_name);
  return next v_label;
end;
$$;

create or replace function public.update_policy_label(
  p_workspace_id uuid,
  p_label_id uuid,
  p_new_name text,
  p_color text default null,
  p_description text default null,
  p_actor_id uuid default null,
  p_actor_name text default null
)
returns setof public.policy_labels
language plpgsql
set search_path = ''
as $$
begin
  perform public.lock_policy_labels(p_workspace_id, true);
  perform set_config('policydesk.version_actor_id', coalesce(p_actor_id::text, ''), true);
  perform set_config('policydesk.version_actor_name', coalesce(p_actor_name, ''), true);
  perform 1 from public.rename_policy_label(p_workspace_id, p_label_id, p_new_name);
  if not found then
    return;
  end if;
  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);

  return query
    update public.policy_labels
    set color = coalesce(p_color, color),
        description = coalesce(p_description, description)
    where id = p_label_id and workspace_id = p_workspace_id
    returning *;
end;
$$;

-- No row: the workspace has no such label. A label in use stays unless it is to be taken off.
create or replace function public.delete_policy_label(
  p_workspace_id uuid,
  p_label_id uuid,
  p_remove_from_policies boolean,
  p_actor_id uuid,
  p_actor_name text
)
returns table (policy_count integer, deleted boolean)
language plpgsql
set search_path = ''
as $$
declare
  v_name text;
  v_count integer;
begin
  perform public.lock_policy_labels(p_workspace_id, true);

  select label.name into v_name
  from public.policy_labels label
  where label.id = p_label_id and label.workspace_id = p_workspace_id
  for update;
  if not found then
    return;
  end if;

  select count(*) into v_count
  from public.policies policy
  where policy.workspace_id = p_workspace_id
    and exists (select 1 from unnest(policy.labels) as used(name) where lower(used.name) = lower(v_name));

  if v_count > 0 and not coalesce(p_remove_from_policies, false) then
    return query select v_count, false;
    return;
  end if;

  perform set_config('policydesk.version_actor_id', coalesce(p_actor_id::text, ''), true);
  perform set_config('policydesk.version_actor_name', coalesce(p_actor_name, ''), true);
  perform public.replace_policy_label(p_workspace_id, v_name, null);
  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);

  delete from public.policy_labels label
  where label.id = p_label_id and label.workspace_id = p_workspace_id;
  return query select v_count, true;
end;
$$;

-- p_label_id goes into p_target_id, which keeps its name, colour and description.
-- No row: the workspace does not have both.
create or replace function public.merge_policy_labels(
  p_workspace_id uuid,
  p_label_id uuid,
  p_target_id uuid,
  p_actor_id uuid,
  p_actor_name text
)
returns table (label_row jsonb, updated_count integer)
language plpgsql
set search_path = ''
as $$
declare
  v_source public.policy_labels%rowtype;
  v_target public.policy_labels%rowtype;
  v_count integer;
begin
  if p_label_id = p_target_id then
    raise exception 'A label cannot be merged into itself.' using errcode = 'check_violation';
  end if;

  perform public.lock_policy_labels(p_workspace_id, true);
  perform 1 from public.policy_labels label
  where label.workspace_id = p_workspace_id and label.id in (p_label_id, p_target_id)
  order by label.id
  for update;

  select * into v_source from public.policy_labels label
  where label.id = p_label_id and label.workspace_id = p_workspace_id;
  select * into v_target from public.policy_labels label
  where label.id = p_target_id and label.workspace_id = p_workspace_id;
  if v_source.id is null or v_target.id is null then
    return;
  end if;

  perform set_config('policydesk.version_actor_id', coalesce(p_actor_id::text, ''), true);
  perform set_config('policydesk.version_actor_name', coalesce(p_actor_name, ''), true);
  v_count := public.replace_policy_label(p_workspace_id, v_source.name, v_target.name);
  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);

  delete from public.policy_labels label
  where label.id = v_source.id and label.workspace_id = p_workspace_id;
  return query select to_jsonb(v_target), v_count;
end;
$$;

-- Puts the label on the p_add policies and takes it off the p_remove ones. A policy that already
-- has 50 labels is left as it is and reported. One policy that is not in the workspace refuses the
-- whole request. No row: the workspace has no such label.
create or replace function public.set_policy_label_policies(
  p_workspace_id uuid,
  p_label_id uuid,
  p_add uuid[],
  p_remove uuid[],
  p_actor_id uuid,
  p_actor_name text
)
returns table (label_row jsonb, updated_count integer, skipped_policy_ids uuid[])
language plpgsql
set search_path = ''
as $$
declare
  v_label public.policy_labels%rowtype;
  v_ids uuid[] := coalesce(p_add, '{}'::uuid[]) || coalesce(p_remove, '{}'::uuid[]);
  v_found integer;
  v_added integer;
  v_removed integer;
  v_skipped uuid[];
begin
  if cardinality(v_ids) > 200 then
    raise exception 'Choose at most 200 policies at a time.' using errcode = 'check_violation';
  end if;

  perform public.lock_policy_labels(p_workspace_id, true);
  select * into v_label from public.policy_labels label
  where label.id = p_label_id and label.workspace_id = p_workspace_id
  for update;
  if not found then
    return;
  end if;

  select count(*) into v_found
  from (
    select policy.id
    from public.policies policy
    where policy.workspace_id = p_workspace_id and policy.id = any(v_ids)
    order by policy.id
    for update
  ) as locked;
  if v_found < (select count(distinct wanted.id) from unnest(v_ids) as wanted(id)) then
    raise exception 'A policy in this request could not be found.' using errcode = 'no_data_found';
  end if;

  select coalesce(array_agg(policy.id order by policy.id), '{}'::uuid[]) into v_skipped
  from public.policies policy
  where policy.workspace_id = p_workspace_id
    and policy.id = any(p_add)
    and cardinality(policy.labels) >= 50
    and not exists (
      select 1 from unnest(policy.labels) as used(name) where lower(used.name) = lower(v_label.name)
    );

  perform set_config('policydesk.version_actor_id', coalesce(p_actor_id::text, ''), true);
  perform set_config('policydesk.version_actor_name', coalesce(p_actor_name, ''), true);

  update public.policies policy
  set labels = array_append(policy.labels, v_label.name),
      updated_at = now()
  where policy.workspace_id = p_workspace_id
    and policy.id = any(p_add)
    and cardinality(policy.labels) < 50
    and not exists (
      select 1 from unnest(policy.labels) as used(name) where lower(used.name) = lower(v_label.name)
    );
  get diagnostics v_added = row_count;

  update public.policies policy
  set labels = array(
        select used.name
        from unnest(policy.labels) with ordinality as used(name, position)
        where lower(used.name) <> lower(v_label.name)
        order by used.position
      ),
      updated_at = now()
  where policy.workspace_id = p_workspace_id
    and policy.id = any(p_remove)
    and exists (
      select 1 from unnest(policy.labels) as used(name) where lower(used.name) = lower(v_label.name)
    );
  get diagnostics v_removed = row_count;

  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);

  return query select to_jsonb(v_label), v_added + v_removed, v_skipped;
end;
$$;

-- A new policy that uses labels from the library. Without any, the API inserts the row directly.
create or replace function public.create_policy_with_labels(
  p_policy jsonb,
  p_required_labels text[]
)
returns setof public.policies
language plpgsql
set search_path = ''
as $$
begin
  perform public.require_policy_labels((p_policy ->> 'workspace_id')::uuid, p_required_labels);

  return query
  insert into public.policies (
    workspace_id, owner_id, created_by, name, description, labels, severity,
    effective_from, effective_until, status, version, submitted_by, submitted_at
  )
  select
    sent.workspace_id, sent.owner_id, sent.created_by, sent.name, coalesce(sent.description, ''),
    coalesce(sent.labels, '{}'::text[]), coalesce(sent.severity, 'medium'),
    sent.effective_from, sent.effective_until, sent.status, sent.version,
    sent.submitted_by, sent.submitted_at
  from jsonb_populate_record(null::public.policies, p_policy) as sent
  returning *;
end;
$$;

-- The two saves now take the label lock and check the names they add. p_required_labels has a
-- default, so an API that does not send it yet keeps working while it is replaced.
drop function if exists public.update_policy_labels(uuid, uuid, integer, text[], text[], uuid, text);

create or replace function public.update_policy_labels(
  p_policy_id uuid,
  p_workspace_id uuid,
  p_expected_version integer,
  p_expected_labels text[],
  p_labels text[],
  p_actor_id uuid,
  p_actor_name text,
  p_required_labels text[] default null
)
returns setof public.policies
language plpgsql
set search_path = ''
as $$
begin
  perform public.require_policy_labels(p_workspace_id, p_required_labels);
  perform set_config('policydesk.version_actor_id', coalesce(p_actor_id::text, ''), true);
  perform set_config('policydesk.version_actor_name', coalesce(p_actor_name, ''), true);

  return query
  update public.policies
  set labels = coalesce(p_labels, '{}'::text[]),
      updated_at = now()
  where id = p_policy_id
    and workspace_id = p_workspace_id
    and status in ('active', 'inactive')
    and version = p_expected_version
    and labels = p_expected_labels
  returning *;

  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);
end;
$$;

drop function if exists public.update_policy_with_version(
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text, text, text[]
);

create or replace function public.update_policy_with_version(
  p_policy_id uuid,
  p_workspace_id uuid,
  p_from_statuses text[],
  p_expected_version integer,
  p_new_version integer,
  p_name text,
  p_description text,
  p_labels text[],
  p_effective_from date,
  p_effective_until date,
  p_status text,
  p_update_submission boolean,
  p_submitted_by uuid,
  p_submitted_at timestamptz,
  p_actor_id uuid,
  p_actor_name text,
  p_severity text default null,
  p_expected_labels text[] default null,
  p_required_labels text[] default null
)
returns setof public.policies
language plpgsql
set search_path = ''
as $$
begin
  if p_new_version <> p_expected_version + 1 then
    raise exception 'Policy version must increment by 1.' using errcode = 'check_violation';
  end if;

  perform public.require_policy_labels(p_workspace_id, p_required_labels);
  perform set_config('policydesk.version_actor_id', coalesce(p_actor_id::text, ''), true);
  perform set_config('policydesk.version_actor_name', coalesce(p_actor_name, ''), true);

  return query
  update public.policies
  set name = p_name,
      description = coalesce(p_description, ''),
      labels = coalesce(p_labels, '{}'::text[]),
      effective_from = p_effective_from,
      effective_until = p_effective_until,
      severity = coalesce(p_severity, severity),
      status = p_status,
      version = p_new_version,
      submitted_by = case when p_update_submission then p_submitted_by else submitted_by end,
      submitted_at = case when p_update_submission then p_submitted_at else submitted_at end,
      updated_at = now()
  where id = p_policy_id
    and workspace_id = p_workspace_id
    and status = any(p_from_statuses)
    and version = p_expected_version
    and (p_expected_labels is null or labels = p_expected_labels)
  returning *;

  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);
end;
$$;

revoke all on function public.lock_policy_labels(uuid, boolean) from public, anon, authenticated;
grant execute on function public.lock_policy_labels(uuid, boolean) to service_role;
revoke all on function public.require_policy_labels(uuid, text[]) from public, anon, authenticated;
grant execute on function public.require_policy_labels(uuid, text[]) to service_role;
revoke all on function public.replace_policy_label(uuid, text, text) from public, anon, authenticated;
grant execute on function public.replace_policy_label(uuid, text, text) to service_role;
revoke all on function public.rename_policy_label(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.rename_policy_label(uuid, uuid, text) to service_role;
revoke all on function public.update_policy_label(uuid, uuid, text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.update_policy_label(uuid, uuid, text, text, text, uuid, text) to service_role;
revoke all on function public.delete_policy_label(uuid, uuid, boolean, uuid, text) from public, anon, authenticated;
grant execute on function public.delete_policy_label(uuid, uuid, boolean, uuid, text) to service_role;
revoke all on function public.merge_policy_labels(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.merge_policy_labels(uuid, uuid, uuid, uuid, text) to service_role;
revoke all on function public.set_policy_label_policies(uuid, uuid, uuid[], uuid[], uuid, text) from public, anon, authenticated;
grant execute on function public.set_policy_label_policies(uuid, uuid, uuid[], uuid[], uuid, text) to service_role;
revoke all on function public.create_policy_with_labels(jsonb, text[]) from public, anon, authenticated;
grant execute on function public.create_policy_with_labels(jsonb, text[]) to service_role;
revoke all on function public.update_policy_labels(uuid, uuid, integer, text[], text[], uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.update_policy_labels(uuid, uuid, integer, text[], text[], uuid, text, text[]) to service_role;
revoke all on function public.update_policy_with_version(
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text, text, text[], text[]
) from public, anon, authenticated;
grant execute on function public.update_policy_with_version(
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text, text, text[], text[]
) to service_role;
