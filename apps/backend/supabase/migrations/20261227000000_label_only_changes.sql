-- A change to an approved policy's labels, and to nothing else, keeps its approval.
--
--   - update_policy_labels is the write for that change. It can only write labels.
--   - A policy's content is every column but the bookkeeping ones, so a column added later is
--     covered without naming it. Changing content needs a new version, and with review on the
--     policy cannot stay approved.
--   - Every label change that keeps the version writes one "labels_changed" history line, with
--     the labels before and after.
--   - A full save and a label save refuse to overwrite labels that changed after they read them.
--   - Labels missing from the library are added in one order, so two saves cannot deadlock.
-- Nothing here grants a client role anything. Safe to run again.

alter table public.policy_approval_events
  drop constraint if exists policy_approval_events_action_check;
alter table public.policy_approval_events
  add constraint policy_approval_events_action_check
  check (action in ('submitted', 'approved', 'rejected', 'reopened', 'deactivated', 'reactivated',
                    'published', 'returned_to_draft', 'labels_changed'));

create or replace function public.enforce_policy_version_bump()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- What may change without a new version. Every other column is what an approval covers.
  v_bookkeeping constant text[] := array['labels', 'status', 'version', 'updated_at', 'submitted_by', 'submitted_at', 'owner_id'];
  v_content_changed boolean;
  v_review_enabled boolean;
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

  v_content_changed := (to_jsonb(new) - v_bookkeeping) is distinct from (to_jsonb(old) - v_bookkeeping);

  if v_content_changed and new.version = old.version then
    raise exception 'Material policy changes must increment policies.version.'
      using errcode = 'check_violation';
  end if;

  if new.version = old.version and new.status is distinct from old.status
    and array(select unnest(new.labels) order by 1) is distinct from array(select unnest(old.labels) order by 1)
  then
    raise exception 'Labels and status cannot change together without a new policy version.'
      using errcode = 'check_violation';
  end if;

  if v_content_changed and old.status in ('active', 'inactive') and new.status in ('active', 'inactive') then
    -- The share lock waits for a setting change that is still in progress.
    select workspace.policy_review_enabled into v_review_enabled
    from public.workspaces workspace where workspace.id = new.workspace_id for share;
    if coalesce(v_review_enabled, false) then
      raise exception 'A changed policy has to be approved again.' using errcode = 'check_violation';
    end if;
  end if;

  return new;
end;
$$;

-- In the same transaction as the change, whoever makes it: a label save, a rename, or any later
-- label tool. A change that comes with a new version is already in the history as an edit.
create or replace function public.record_policy_label_change()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_before text := coalesce(nullif(array_to_string(old.labels, ', '), ''), 'none');
  v_after text := coalesce(nullif(array_to_string(new.labels, ', '), ''), 'none');
begin
  if new.workspace_id is not null and new.version = old.version
    and array(select unnest(new.labels) order by 1) is distinct from array(select unnest(old.labels) order by 1)
  then
    -- A note holds 1000 characters, so each list is cut to fit.
    insert into public.policy_approval_events (workspace_id, policy_id, policy_name, policy_version, action, actor_id, actor_name, note)
    values (
      new.workspace_id,
      new.id,
      new.name,
      new.version,
      'labels_changed',
      nullif(current_setting('policydesk.version_actor_id', true), '')::uuid,
      coalesce(nullif(current_setting('policydesk.version_actor_name', true), ''), 'Unknown member'),
      format(
        'Before: %s. After: %s.',
        case when char_length(v_before) > 480 then left(v_before, 479) || '…' else v_before end,
        case when char_length(v_after) > 480 then left(v_after, 479) || '…' else v_after end
      )
    );
  end if;
  return null;
end;
$$;
revoke all on function public.record_policy_label_change() from public, anon, authenticated;

drop trigger if exists record_policy_label_change on public.policies;
create trigger record_policy_label_change
  after update of labels on public.policies
  for each row execute function public.record_policy_label_change();

-- Only an approved policy, only the version and labels the caller read, only the labels.
create or replace function public.update_policy_labels(
  p_policy_id uuid,
  p_workspace_id uuid,
  p_expected_version integer,
  p_expected_labels text[],
  p_labels text[],
  p_actor_id uuid,
  p_actor_name text
)
returns setof public.policies
language plpgsql
set search_path = ''
as $$
begin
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
revoke all on function public.update_policy_labels(uuid, uuid, integer, text[], text[], uuid, text)
  from public, anon, authenticated;
grant execute on function public.update_policy_labels(uuid, uuid, integer, text[], text[], uuid, text)
  to service_role;

-- A full save also names the labels it read, since a label save no longer moves the version.
-- The signature changes, so the old function is dropped rather than left as a second overload.
drop function if exists public.update_policy_with_version(
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text, text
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
  p_expected_labels text[] default null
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
    and (p_expected_labels is null or labels = p_expected_labels)
  returning *;

  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);
end;
$$;
revoke all on function public.update_policy_with_version(
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text, text, text[]
) from public, anon, authenticated;
grant execute on function public.update_policy_with_version(
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text, text, text[]
) to service_role;

-- A rename names the person too, for the history line on each policy that has the label.
drop function if exists public.update_policy_label(uuid, uuid, text, text, text);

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
  perform set_config('policydesk.version_actor_id', coalesce(p_actor_id::text, ''), true);
  perform set_config('policydesk.version_actor_name', coalesce(p_actor_name, ''), true);
  -- The history line needs the workspace row. Take it before any policy, the order in which
  -- set_workspace_policy_review takes them, or the two can deadlock.
  perform 1 from public.workspaces where id = p_workspace_id for key share;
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
revoke all on function public.update_policy_label(uuid, uuid, text, text, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.update_policy_label(uuid, uuid, text, text, text, uuid, text)
  to service_role;

create or replace function public.add_missing_policy_labels()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.policy_labels (workspace_id, owner_id, created_by, name)
  select
    new.workspace_id,
    -- The person saving, where the write names them; else the policy's creator.
    coalesce(nullif(current_setting('policydesk.version_actor_id', true), '')::uuid, new.owner_id),
    coalesce(
      nullif(current_setting('policydesk.version_actor_name', true), ''),
      new.created_by,
      'Unknown member'
    ),
    used.label
  from unnest(new.labels) with ordinality as used(label, position)
  where char_length(used.label) between 2 and 32 and btrim(used.label) <> ''
  -- Two saves take the new names in the same order; the first spelling of one still wins.
  order by lower(used.label), used.position
  on conflict do nothing;
  return null;
end;
$$;
