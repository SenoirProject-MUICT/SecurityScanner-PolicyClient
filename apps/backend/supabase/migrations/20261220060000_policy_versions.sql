-- Immutable text snapshots for each policy version.
--
-- Keeps every version's name, description, labels, effective dates, and status
-- so the detail view can show an approved version (e.g. v2) while a newer
-- version (e.g. v3) waits for approval, and unlocks version compare.
--
-- Security & invariants:
--   - Workspace members (any active role) can read versions of policies in their
--     workspace, matching how public.policies is read today.
--   - Client roles (anon, authenticated) have no insert, update, or delete
--     grants; only backend writes through the service role and triggers run.
--   - A composite FK (policy_id, workspace_id) prevents cross-workspace rows.
--   - Triggers on public.policies guarantee every version has a snapshot written
--     in the same transaction, and reject material edits that do not increment
--     policies.version (except label renames, which set policydesk.label_rename).
--   - Material columns match services/policies.py MATERIAL_FIELDS:
--     name, description, labels, effective_from, effective_until.

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'policies_id_workspace_unique'
      and conrelid = 'public.policies'::regclass
  ) then
    alter table public.policies
      add constraint policies_id_workspace_unique unique (id, workspace_id);
  end if;
end;
$$;

create table if not exists public.policy_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  policy_id uuid not null,
  version integer not null check (version >= 1),
  name text not null,
  description text not null default '',
  labels text[] not null default '{}',
  effective_from date,
  effective_until date,
  status text not null check (status in ('draft', 'pending', 'active', 'inactive', 'rejected')),
  created_by uuid references auth.users(id) on delete set null,
  created_by_name text not null default 'Unknown member',
  created_at timestamptz default now(),
  constraint policy_versions_policy_version_unique unique (policy_id, version),
  constraint policy_versions_policy_workspace_fkey
    foreign key (policy_id, workspace_id)
    references public.policies (id, workspace_id)
    on delete cascade,
  constraint policy_versions_effective_dates_valid check (
    effective_until is null or effective_from is null or effective_until >= effective_from
  )
);

create index if not exists policy_versions_workspace_policy_version_idx
  on public.policy_versions (workspace_id, policy_id, version desc);

alter table public.policy_versions enable row level security;
revoke all on table public.policy_versions from anon, authenticated;
grant select on table public.policy_versions to authenticated;
grant select, insert, update on table public.policy_versions to service_role;

drop policy if exists "Workspace members can read policy versions" on public.policy_versions;
create policy "Workspace members can read policy versions" on public.policy_versions
  for select to authenticated using (
    exists (
      select 1
      from public.workspace_memberships membership
      where membership.workspace_id = policy_versions.workspace_id
        and membership.user_id = (select auth.uid())
        and membership.status = 'active'
    )
  );

-- Backfill each existing workspace policy's current version as its first stored snapshot.
-- Version 1 always comes from the policy creator and policies.created_at (never updated_at,
-- which approvals or status toggles overwrite). Higher versions only use the earliest
-- reopened event for that version, which is written on a material edit of an approved policy;
-- submitted and published events can happen later on an already-saved draft without changing
-- the version, so any v > 1 without a reopened event records unknown metadata explicitly.
insert into public.policy_versions (
  workspace_id,
  policy_id,
  version,
  name,
  description,
  labels,
  effective_from,
  effective_until,
  status,
  created_by,
  created_by_name,
  created_at
)
select
  p.workspace_id,
  p.id,
  greatest(coalesce(p.version, 1), 1),
  p.name,
  coalesce(p.description, ''),
  coalesce(p.labels, '{}'::text[]),
  p.effective_from,
  p.effective_until,
  p.status,
  case
    when greatest(coalesce(p.version, 1), 1) = 1 then p.owner_id
    else ev.actor_id
  end,
  case
    when greatest(coalesce(p.version, 1), 1) = 1
      then coalesce(nullif(btrim(p.created_by), ''), 'Unknown member')
    else coalesce(nullif(btrim(ev.actor_name), ''), 'Unknown member')
  end,
  case
    when greatest(coalesce(p.version, 1), 1) = 1 then p.created_at
    else ev.occurred_at
  end
from public.policies p
left join lateral (
  select e.actor_id, e.actor_name, e.occurred_at
  from public.policy_approval_events e
  where e.workspace_id = p.workspace_id
    and e.policy_id = p.id
    and e.policy_version = greatest(coalesce(p.version, 1), 1)
    and e.action = 'reopened'
  order by e.occurred_at asc, e.id asc
  limit 1
) ev on true
where p.workspace_id is not null
on conflict (policy_id, version) do nothing;

-- Keep rename_policy_label compatible with the material-change trigger: renaming a
-- workspace label updates policies.labels in place without bumping policies.version or
-- rewriting historical version snapshots.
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

  perform set_config('policydesk.label_rename', 'true', true);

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

  perform set_config('policydesk.label_rename', '', true);

  return next v_label;
end;
$$;
revoke all on function public.rename_policy_label(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.rename_policy_label(uuid, uuid, text) to service_role;

-- Enforce that material edits always advance policies.version by exactly 1.
-- Matches services/policies.py MATERIAL_FIELDS and _material_values normalization.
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
  );

  if v_material_changed and new.version = old.version then
    raise exception 'Material policy changes must increment policies.version.'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists enforce_policy_version_bump on public.policies;
create trigger enforce_policy_version_bump
  before update on public.policies
  for each row execute function public.enforce_policy_version_bump();

-- Write a policy_versions row inside the same transaction whenever a policy is
-- created or its version increments, and keep the current version's status in sync.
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

drop trigger if exists record_policy_version on public.policies;
create trigger record_policy_version
  after insert or update on public.policies
  for each row execute function public.record_policy_version();

-- Atomic update for material edits: passes the acting editor into transaction-local
-- settings so record_policy_version attributes the new version accurately.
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
  p_actor_name text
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
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text
) from public, anon, authenticated;
grant execute on function public.update_policy_with_version(
  uuid, uuid, text[], integer, integer, text, text, text[], date, date, text, boolean, uuid, timestamptz, uuid, text
) to service_role;
