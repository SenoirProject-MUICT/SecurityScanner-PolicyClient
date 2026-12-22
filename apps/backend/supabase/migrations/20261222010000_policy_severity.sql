-- Policy severity: how serious it is if a policy is broken (low, medium or high).
--
--   - public.policies and public.policy_versions get severity, never null. Existing rows and
--     existing version snapshots read as 'medium'.
--   - Severity is a material column: changing it must increment policies.version, and every
--     version snapshot records it.
--   - update_policy_with_version takes p_severity last, with a default of null (keep the stored
--     value), so a caller from before this migration keeps working.
--   - Table grants and row level security already cover the new column.
-- Safe to run again.

alter table public.policies add column if not exists severity text not null default 'medium'
  constraint policies_severity_check check (severity in ('low', 'medium', 'high'));

alter table public.policy_versions add column if not exists severity text not null default 'medium'
  constraint policy_versions_severity_check check (severity in ('low', 'medium', 'high'));

create or replace function public.enforce_policy_version_bump()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_old_labels text[];
  v_new_labels text[];
  v_material_changed boolean;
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

  if coalesce(current_setting('policydesk.label_rename', true), '') = 'true' then
    return new;
  end if;

  select coalesce(array_agg(item order by item), '{}'::text[])
    into v_old_labels
    from unnest(coalesce(old.labels, '{}'::text[])) as item;

  select coalesce(array_agg(item order by item), '{}'::text[])
    into v_new_labels
    from unnest(coalesce(new.labels, '{}'::text[])) as item;

  v_material_changed := (
    new.name is distinct from old.name
    or coalesce(new.description, '') is distinct from coalesce(old.description, '')
    or v_new_labels is distinct from v_old_labels
    or new.effective_from is distinct from old.effective_from
    or new.effective_until is distinct from old.effective_until
    or new.severity is distinct from old.severity
  );

  if v_material_changed and new.version = old.version then
    raise exception 'Material policy changes must increment policies.version.'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create or replace function public.record_policy_version()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor_id uuid;
  v_actor_name text;
begin
  if new.workspace_id is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    v_actor_id := coalesce(
      nullif(btrim(current_setting('policydesk.version_actor_id', true)), '')::uuid,
      new.owner_id
    );
    v_actor_name := coalesce(
      nullif(btrim(current_setting('policydesk.version_actor_name', true)), ''),
      nullif(btrim(new.created_by), ''),
      'Unknown member'
    );

    insert into public.policy_versions (
      workspace_id,
      policy_id,
      version,
      name,
      description,
      labels,
      effective_from,
      effective_until,
      severity,
      status,
      created_by,
      created_by_name,
      created_at
    ) values (
      new.workspace_id,
      new.id,
      new.version,
      new.name,
      coalesce(new.description, ''),
      coalesce(new.labels, '{}'::text[]),
      new.effective_from,
      new.effective_until,
      new.severity,
      new.status,
      v_actor_id,
      v_actor_name,
      coalesce(new.created_at, now())
    );
  elsif new.version > old.version then
    v_actor_id := coalesce(
      nullif(btrim(current_setting('policydesk.version_actor_id', true)), '')::uuid,
      new.submitted_by,
      new.owner_id
    );
    v_actor_name := coalesce(
      nullif(btrim(current_setting('policydesk.version_actor_name', true)), ''),
      case
        when new.submitted_by is null or new.submitted_by = new.owner_id
          then nullif(btrim(new.created_by), '')
      end,
      'Unknown member'
    );

    insert into public.policy_versions (
      workspace_id,
      policy_id,
      version,
      name,
      description,
      labels,
      effective_from,
      effective_until,
      severity,
      status,
      created_by,
      created_by_name,
      created_at
    ) values (
      new.workspace_id,
      new.id,
      new.version,
      new.name,
      coalesce(new.description, ''),
      coalesce(new.labels, '{}'::text[]),
      new.effective_from,
      new.effective_until,
      new.severity,
      new.status,
      v_actor_id,
      v_actor_name,
      coalesce(new.updated_at, now())
    );
  elsif new.status is distinct from old.status then
    -- Only the current version's status moves forward (e.g. pending -> active/rejected);
    -- historical versions and all content columns remain untouched.
    update public.policy_versions
    set status = new.status
    where policy_id = new.id
      and workspace_id = new.workspace_id
      and version = new.version;
  end if;

  return new;
end;
$$;

-- The signature changes, so the old function is dropped rather than left as a second overload.
drop function if exists public.update_policy_with_version(
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text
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
  p_severity text default null
)
returns setof public.policies
language plpgsql
set search_path = ''
as $$
begin
  if p_new_version <> p_expected_version + 1 then
    raise exception 'Policy version must increment by 1.' using errcode = 'check_violation';
  end if;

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
  returning *;

  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);
end;
$$;
revoke all on function public.update_policy_with_version(
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text, text
) from public, anon, authenticated;
grant execute on function public.update_policy_with_version(
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text, text
) to service_role;
