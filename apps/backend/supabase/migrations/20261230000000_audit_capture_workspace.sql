-- Workspace audit log: record changes to policies, labels, members, join codes, API keys and
-- workspace settings.
--
--   - A trigger writes the entry in the change's own transaction: no entry, no change.
--   - A function that changes many rows writes one entry itself. It sets "zentra.audit_bulk" while it
--     works, and the row triggers then leave out only what that change does: a labels-only change to
--     a policy, or a return to draft. The flag cannot hide an edit or an approval.
--   - Deleting a workspace leaves the one "workspace.deleted" entry: audit_capture skips the rows
--     the cascade removes. Inserts and updates are never skipped.
--   - Only named columns are compared, so bookkeeping (timestamps, "updated_by", a column set to null
--     when an account is deleted) is not a change.

-- "member.renamed" is new; the rest is unchanged.
create or replace function public.audit_category(p_action text)
returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_action in (
      'policy.created', 'policy.edited', 'policy.submitted', 'policy.approved', 'policy.rejected',
      'policy.published', 'policy.moved_to_draft', 'policy.turned_on', 'policy.turned_off',
      'policy.deleted') then 'policies'
    when p_action in (
      'label.created', 'label.edited', 'label.deleted', 'label.merged', 'label.policies_changed')
      then 'labels'
    when p_action in (
      'member.invited', 'member.invite_cancelled', 'member.joined', 'member.invite_declined',
      'member.role_changed', 'member.disabled', 'member.enabled', 'member.removed', 'member.left',
      'member.ownership_transferred', 'member.account_relinked', 'member.renamed') then 'members'
    when p_action in ('join_code.created', 'join_code.revealed', 'join_code.revoked') then 'join_codes'
    when p_action in ('api_key.created', 'api_key.revoked') then 'api_keys'
    when p_action in (
      'github.connected', 'github.disconnected', 'github.repository_linked',
      'github.repository_unlinked', 'github.app_created', 'github.suspended', 'github.unsuspended',
      'repository.history_deleted') then 'github'
    when p_action in (
      'scanner.setup_pr_opened', 'scanner.trust_changed', 'scanner.settings_changed') then 'scanner'
    when p_action in ('pull_request.merged', 'pull_request.closed', 'pull_request.reopened')
      then 'pull_requests'
    when p_action in (
      'review.taken', 'review.reassigned', 'review.decided', 'review.decision_edited',
      'risk_type.added', 'risk_type.removed') then 'reviews'
    when p_action in (
      'training.downloaded', 'training.sample_excluded', 'training.sample_included',
      'training.retention_changed') then 'training'
    when p_action in (
      'workspace.created', 'workspace.renamed', 'workspace.deleted', 'workspace.banner_changed',
      'workspace.review_setting_changed', 'workspace.self_approval_changed',
      'workspace.notification_rules_changed', 'workspace.audit_started') then 'workspace'
    when p_action = 'audit.exported' then 'audit'
  end;
$$;

-- As before, plus: an API key is named by its ID, and a person's own change that arrives through the
-- auth service (no API request, so no token and no header) is theirs.
create or replace function public.audit_actor(out kind text, out user_id uuid, out request_id text)
language plpgsql stable
set search_path = ''
as $$
declare
  v_header jsonb;
begin
  user_id := auth.uid();
  if user_id is not null then
    kind := 'user';
    return;
  end if;
  kind := 'unknown';
  if auth.role() is null then
    -- Set only by audit_member_renamed, for the write it is recording.
    user_id := nullif(current_setting('zentra.audit_self', true), '')::uuid;
    if user_id is not null then
      kind := 'user';
    end if;
    return;
  end if;
  if auth.role() is distinct from 'service_role' then
    return;
  end if;
  begin
    v_header := (nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-zentra-actor')::jsonb;
    if v_header ->> 'kind' = 'user' then
      user_id := (v_header ->> 'user_id')::uuid;
      if user_id is not null then
        kind := 'user';
      end if;
    elsif v_header ->> 'kind' = 'api_key' then
      user_id := (v_header ->> 'api_key_id')::uuid;
      kind := 'api_key';
    elsif v_header ->> 'kind' in ('webhook', 'system') then
      kind := v_header ->> 'kind';
    end if;
    if kind <> 'unknown' then
      request_id := left(v_header ->> 'request_id', 64);
    end if;
  exception when others then
    kind := 'unknown';
    user_id := null;
    request_id := null;
  end;
end;
$$;

-- Whether the server says the person wrote a note with this policy step. The note itself is stored
-- after the change, in another request, and is never copied here.
create function public.audit_request_has_note()
returns boolean
language plpgsql stable
set search_path = ''
as $$
begin
  return auth.role() is not distinct from 'service_role' and coalesce(
    (nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-zentra-actor')::jsonb
      ->> 'has_note' = 'true', false);
exception when others then
  return false;
end;
$$;

-- The first names of a list: at most 20, each at most 80 characters, and no more than fit beside the
-- rest of an entry (details may hold 8 KB). The full length goes in "<name>_total".
create function public.audit_names(p_names text[])
returns jsonb
language sql immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(sized.name order by sized.position), '[]'::jsonb)
  from (
    select left(listed.name, 80) as name, listed.position,
      sum(octet_length(to_jsonb(left(listed.name, 80))::text) + 2)
        over (order by listed.position) as size
    from unnest(p_names) with ordinality as listed(name, position)
    where listed.position <= 20
  ) as sized
  where sized.size <= 1600;
$$;

-- The name held before this action belongs to the person acting: it names nobody else, such as a
-- new owner. Otherwise unchanged.
create or replace function public.audit_actor_name(p_workspace_id uuid, p_kind text, p_user_id uuid)
returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v_found boolean;
  v_email text;
  v_own text;
  v_member_name text;
  v_member_email text;
  v_name text;
begin
  if p_kind <> 'user' then
    return case p_kind
      when 'webhook' then 'GitHub'
      when 'system' then 'System'
      when 'api_key' then 'API key'
      else 'Unknown'
    end;
  end if;
  select true, account.email,
    coalesce(nullif(btrim(account.raw_user_meta_data ->> 'full_name'), ''),
             nullif(btrim(account.raw_user_meta_data ->> 'name'), ''))
  into v_found, v_email, v_own
  from auth.users as account where account.id = p_user_id;
  if v_found and v_own is null then
    return 'Unnamed member';
  end if;
  select member.display_name, member.email into v_member_name, v_member_email
  from public.workspace_memberships as member
  where member.workspace_id = p_workspace_id and member.user_id = p_user_id;
  -- The profile's name, then the one held before this action, then the workspace's. A copy that is
  -- only the start of an email address is passed over, unless that is the name the person chose.
  select btrim(candidate.name) into v_name
  from (values
    (1, (select profile.display_name from public.profiles as profile where profile.id = p_user_id)),
    (2, case when p_user_id = (select actor.user_id from public.audit_actor() as actor)
      then public.audit_actor_before(p_workspace_id) ->> 'name' end),
    (3, v_member_name),
    (4, v_own)
  ) as candidate (rank, name)
  where btrim(coalesce(candidate.name, '')) <> ''
    and (lower(btrim(candidate.name)) = lower(v_own)
      or lower(btrim(candidate.name)) not in (
        lower(split_part(coalesce(v_email, ''), '@', 1)),
        lower(split_part(coalesce(v_member_email, ''), '@', 1))))
  order by candidate.rank
  limit 1;
  return left(coalesce(v_name, 'Unknown'), 200);
end;
$$;

-- Policies ---------------------------------------------------------------------------------------

create function public.audit_policy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bulk text := current_setting('zentra.audit_bulk', true);
  v_old jsonb;
  v_new jsonb;
  v_changed text[];
  v_details jsonb;
  v_before jsonb;
  v_after jsonb;
  v_action text;
begin
  if tg_op = 'DELETE' then
    perform public.audit_capture(
      old.workspace_id, 'policy.deleted', 'policy', old.id::text, old.name,
      jsonb_build_object('version', old.version, 'status', old.status));
    return null;
  end if;
  if tg_op = 'INSERT' then
    perform public.audit_record(
      new.workspace_id, 'policy.created', 'policy', new.id::text, new.name,
      jsonb_build_object('version', new.version, 'status', new.status, 'severity', new.severity));
    return null;
  end if;

  v_old := to_jsonb(old);
  v_new := to_jsonb(new);
  if (v_bulk = 'labels' and v_old - '{labels,updated_at}'::text[] = v_new - '{labels,updated_at}'::text[])
    or (v_bulk = 'review' and new.status = 'draft'
      and v_old - '{status,submitted_by,submitted_at,updated_at}'::text[]
        = v_new - '{status,submitted_by,submitted_at,updated_at}'::text[])
  then
    return null;
  end if;

  select coalesce(array_agg(content.field order by content.position), '{}') into v_changed
  from unnest(array['name', 'description', 'labels', 'severity', 'effective_from', 'effective_until'])
    with ordinality as content(field, position)
  where (v_old -> content.field) is distinct from (v_new -> content.field);

  if cardinality(v_changed) > 0 then
    v_details := public.audit_changes(
      v_old, v_new,
      array_remove(array_remove(array_remove(v_changed, 'name'), 'description'), 'labels')
        || 'version'::text);
    v_before := v_details -> 'before';
    v_after := v_details -> 'after';
    -- Compared in full above, stored cut: the database sets no length on a policy name. The
    -- description is named as changed and never copied.
    if 'name' = any(v_changed) then
      v_before := v_before || jsonb_build_object('name', left(old.name, 200));
      v_after := v_after || jsonb_build_object('name', left(new.name, 200));
    end if;
    if 'labels' = any(v_changed) then
      v_before := v_before || jsonb_build_object(
        'labels', public.audit_names(old.labels), 'labels_total', cardinality(old.labels));
      v_after := v_after || jsonb_build_object(
        'labels', public.audit_names(new.labels), 'labels_total', cardinality(new.labels));
    end if;
    perform public.audit_record(
      new.workspace_id, 'policy.edited', 'policy', new.id::text, new.name,
      case when v_before = '{}' and v_after = '{}' then '{}'::jsonb
        else jsonb_build_object('before', v_before, 'after', v_after) end
      || jsonb_build_object(
        'changed_fields', to_jsonb(v_changed), 'changed_fields_total', cardinality(v_changed)));
  end if;

  -- A pending policy that is edited is submitted again, which shows only in "submitted_at".
  if new.status = 'pending'
    and (old.status <> 'pending' or new.submitted_at is distinct from old.submitted_at)
  then
    v_action := 'policy.submitted';
    v_details := jsonb_build_object(
      'version', new.version, 'has_note', public.audit_request_has_note());
    -- Submitting an active policy takes it out of force.
    if old.status = 'active' then
      v_details := v_details || public.audit_changes(v_old, v_new, '{status}');
    end if;
  elsif new.status <> old.status then
    if new.status = 'rejected'
      or (new.status = 'active' and old.status = 'pending' and exists (
        select 1 from public.workspaces
        where id = new.workspace_id and policy_review_enabled))
    then
      v_action := case new.status when 'rejected' then 'policy.rejected' else 'policy.approved' end;
      v_details := jsonb_build_object(
        'version', new.version,
        'has_note', public.audit_request_has_note(),
        'self_approved', coalesce(
          old.submitted_by = (select actor.user_id from public.audit_actor() as actor), false));
    elsif new.status = 'inactive' or old.status = 'inactive' and new.status = 'active' then
      v_action := case new.status when 'inactive' then 'policy.turned_off' else 'policy.turned_on' end;
      v_details := public.audit_changes(v_old, v_new, '{status}');
    else
      v_action := case new.status when 'active' then 'policy.published' else 'policy.moved_to_draft' end;
      v_details := public.audit_changes(v_old, v_new, '{status}')
        || jsonb_build_object('version', new.version);
    end if;
  end if;
  if v_action is not null then
    perform public.audit_record(
      new.workspace_id, v_action, 'policy', new.id::text, new.name, v_details);
  end if;
  return null;
end;
$$;

create trigger audit_capture_policies
  after insert or update or delete on public.policies
  for each row execute function public.audit_policy();

-- Labels -----------------------------------------------------------------------------------------

-- What "label.edited" stores, or null if the name, colour and description are unchanged.
create function public.audit_label_edit(p_old public.policy_labels, p_new public.policy_labels)
returns jsonb
language sql immutable
set search_path = ''
as $$
  select case when count(*) > 0 then
    -- A change to the description alone has nothing to show before and after.
    coalesce(
      nullif(
        public.audit_changes(to_jsonb(p_old), to_jsonb(p_new), '{name,color}'),
        '{"before": {}, "after": {}}'),
      '{}')
    || jsonb_build_object(
      'changed_fields', jsonb_agg(content.field order by content.position),
      'changed_fields_total', count(*))
  end
  from unnest(array['name', 'color', 'description']) with ordinality as content(field, position)
  where (to_jsonb(p_old) -> content.field) is distinct from (to_jsonb(p_new) -> content.field);
$$;

create function public.audit_policy_label()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_details jsonb;
begin
  if tg_op = 'INSERT' then
    perform public.audit_record(
      new.workspace_id, 'label.created', 'label', new.id::text, new.name,
      jsonb_strip_nulls(jsonb_build_object('name', new.name, 'color', new.color)));
  elsif current_setting('zentra.audit_bulk', true) = 'labels' then
    -- The function making this change writes its own entry. A creation is always recorded.
    return null;
  elsif tg_op = 'UPDATE' then
    v_details := public.audit_label_edit(old, new);
    if v_details is not null then
      perform public.audit_record(
        new.workspace_id, 'label.edited', 'label', new.id::text, new.name, v_details);
    end if;
  else
    perform public.audit_capture(
      old.workspace_id, 'label.deleted', 'label', old.id::text, old.name,
      jsonb_build_object('policy_count', (
        select count(*) from public.policies as policy
        where policy.workspace_id = old.workspace_id and exists (
          select 1 from unnest(policy.labels) as used(name)
          where lower(used.name) = lower(old.name)))));
  end if;
  return null;
end;
$$;

create trigger audit_capture_policy_labels
  after insert or update or delete on public.policy_labels
  for each row execute function public.audit_policy_label();

-- The four label functions and the review setting now write one entry each, so they run as the
-- owner. They stay callable by the service role only, after the API has checked the person's role,
-- and each still touches only the workspace it is given.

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
security definer
set search_path = ''
as $$
declare
  v_before public.policy_labels%rowtype;
  v_after public.policy_labels%rowtype;
  v_details jsonb;
begin
  perform public.lock_policy_labels(p_workspace_id, true);
  select * into v_before from public.policy_labels label
  where label.id = p_label_id and label.workspace_id = p_workspace_id
  for update;
  if not found then
    return;
  end if;

  perform set_config('zentra.audit_bulk', 'labels', true);
  perform set_config('policydesk.version_actor_id', coalesce(p_actor_id::text, ''), true);
  perform set_config('policydesk.version_actor_name', coalesce(p_actor_name, ''), true);
  perform 1 from public.rename_policy_label(p_workspace_id, p_label_id, p_new_name);
  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);

  update public.policy_labels
  set color = coalesce(p_color, color),
      description = coalesce(p_description, description)
  where id = p_label_id and workspace_id = p_workspace_id
  returning * into v_after;
  perform set_config('zentra.audit_bulk', '', true);

  v_details := public.audit_label_edit(v_before, v_after);
  if v_details is not null then
    perform public.audit_record(
      p_workspace_id, 'label.edited', 'label', p_label_id::text, v_after.name, v_details);
  end if;
  return next v_after;
end;
$$;

create or replace function public.delete_policy_label(
  p_workspace_id uuid,
  p_label_id uuid,
  p_remove_from_policies boolean,
  p_actor_id uuid,
  p_actor_name text
)
returns table (policy_count integer, deleted boolean)
language plpgsql
security definer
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

  perform set_config('zentra.audit_bulk', 'labels', true);
  perform set_config('policydesk.version_actor_id', coalesce(p_actor_id::text, ''), true);
  perform set_config('policydesk.version_actor_name', coalesce(p_actor_name, ''), true);
  perform public.replace_policy_label(p_workspace_id, v_name, null);
  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);

  delete from public.policy_labels label
  where label.id = p_label_id and label.workspace_id = p_workspace_id;
  perform set_config('zentra.audit_bulk', '', true);

  perform public.audit_record(
    p_workspace_id, 'label.deleted', 'label', p_label_id::text, v_name,
    jsonb_build_object('policy_count', v_count));
  return query select v_count, true;
end;
$$;

create or replace function public.merge_policy_labels(
  p_workspace_id uuid,
  p_label_id uuid,
  p_target_id uuid,
  p_actor_id uuid,
  p_actor_name text
)
returns table (label_row jsonb, updated_count integer)
language plpgsql
security definer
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

  perform set_config('zentra.audit_bulk', 'labels', true);
  perform set_config('policydesk.version_actor_id', coalesce(p_actor_id::text, ''), true);
  perform set_config('policydesk.version_actor_name', coalesce(p_actor_name, ''), true);
  v_count := public.replace_policy_label(p_workspace_id, v_source.name, v_target.name);
  perform set_config('policydesk.version_actor_id', '', true);
  perform set_config('policydesk.version_actor_name', '', true);

  delete from public.policy_labels label
  where label.id = v_source.id and label.workspace_id = p_workspace_id;
  perform set_config('zentra.audit_bulk', '', true);

  perform public.audit_record(
    p_workspace_id, 'label.merged', 'label', v_source.id::text, v_source.name,
    jsonb_build_object('into', v_target.name, 'policy_count', v_count));
  return query select to_jsonb(v_target), v_count;
end;
$$;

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
security definer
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

  perform set_config('zentra.audit_bulk', 'labels', true);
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
  perform set_config('zentra.audit_bulk', '', true);

  if v_added + v_removed > 0 then
    perform public.audit_record(
      p_workspace_id, 'label.policies_changed', 'label', p_label_id::text, v_label.name,
      jsonb_build_object('added', v_added, 'removed', v_removed));
  end if;
  return query select to_jsonb(v_label), v_added + v_removed, v_skipped;
end;
$$;

create or replace function public.set_workspace_policy_review(
  p_workspace_id uuid, p_enabled boolean, p_actor_id uuid, p_actor_name text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  was_enabled boolean;
  v_name text;
  returned_count integer := 0;
begin
  if not exists (
    select 1 from public.workspace_memberships membership
    where membership.workspace_id = p_workspace_id and membership.user_id = p_actor_id
      and membership.role = 'owner' and membership.status = 'active'
  ) then
    raise exception 'Only the workspace owner can change policy review.' using errcode = 'insufficient_privilege';
  end if;

  select workspace.policy_review_enabled, workspace.name into was_enabled, v_name
  from public.workspaces workspace where workspace.id = p_workspace_id for update;
  if was_enabled is not distinct from p_enabled then
    return 0;
  end if;
  perform set_config('zentra.audit_bulk', 'review', true);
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
  perform set_config('zentra.audit_bulk', '', true);

  perform public.audit_record(
    p_workspace_id, 'workspace.review_setting_changed', 'workspace', p_workspace_id::text, v_name,
    jsonb_build_object(
      'before', jsonb_build_object('enabled', was_enabled),
      'after', jsonb_build_object('enabled', p_enabled))
    || case when p_enabled then '{}'::jsonb
         else jsonb_build_object('returned_to_draft', returned_count) end);
  return returned_count;
end;
$$;

revoke all on function
  public.update_policy_label(uuid, uuid, text, text, text, uuid, text),
  public.delete_policy_label(uuid, uuid, boolean, uuid, text),
  public.merge_policy_labels(uuid, uuid, uuid, uuid, text),
  public.set_policy_label_policies(uuid, uuid, uuid[], uuid[], uuid, text),
  public.set_workspace_policy_review(uuid, boolean, uuid, text)
from public, anon, authenticated;
grant execute on function
  public.update_policy_label(uuid, uuid, text, text, text, uuid, text),
  public.delete_policy_label(uuid, uuid, boolean, uuid, text),
  public.merge_policy_labels(uuid, uuid, uuid, uuid, text),
  public.set_policy_label_policies(uuid, uuid, uuid[], uuid[], uuid, text),
  public.set_workspace_policy_review(uuid, boolean, uuid, text)
to service_role;

-- Members ----------------------------------------------------------------------------------------

create function public.audit_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.workspace_memberships%rowtype;
  v_name text;
  v_actor uuid;
begin
  if tg_op = 'DELETE' then
    v_row := old;
  else
    v_row := new;
  end if;
  v_name := public.audit_actor_name(v_row.workspace_id, 'user', v_row.user_id);

  if tg_op = 'DELETE' then
    -- The row's own person declines or leaves; anyone else cancels or removes.
    v_actor := (select actor.user_id from public.audit_actor() as actor);
    if old.status = 'invited' and v_name in ('Unnamed member', 'Unknown') then
      v_name := '';
    end if;
    perform public.audit_capture(
      old.workspace_id,
      case
        when old.status = 'invited' then
          case when old.user_id = v_actor then 'member.invite_declined' else 'member.invite_cancelled' end
        else case when old.user_id = v_actor then 'member.left' else 'member.removed' end
      end,
      'member', old.id::text, v_name, jsonb_build_object('role', old.role));
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.status = 'invited' then
      -- Only an email address is known to the inviter, and it is never stored.
      perform public.audit_record(
        new.workspace_id, 'member.invited', 'member', new.id::text, '',
        jsonb_build_object('role', new.role));
    elsif new.status = 'active' and not (new.role = 'owner' and not exists (
      -- The first owner comes with the workspace: "workspace.created" says so.
      select 1 from public.workspace_memberships
      where workspace_id = new.workspace_id and id <> new.id))
    then
      perform public.audit_record(
        new.workspace_id, 'member.joined', 'member', new.id::text, v_name,
        jsonb_build_object('role', new.role, 'invited', false));
    end if;
    return null;
  end if;

  if old.status = 'invited' and new.status = 'active' then
    perform public.audit_record(
      new.workspace_id, 'member.joined', 'member', new.id::text, v_name,
      jsonb_build_object('role', new.role, 'invited', true));
    return null;
  end if;

  if new.status <> old.status then
    perform public.audit_record(
      new.workspace_id,
      case new.status
        when 'disabled' then 'member.disabled'
        when 'active' then 'member.enabled'
        else 'member.invited'
      end,
      'member', new.id::text, case new.status when 'invited' then '' else v_name end,
      case new.status
        when 'invited' then jsonb_build_object('role', new.role)
        else public.audit_changes(to_jsonb(old), to_jsonb(new), '{status}')
      end);
  end if;

  if new.role <> old.role then
    if new.role = 'owner' then
      perform public.audit_record(
        new.workspace_id, 'member.ownership_transferred', 'member', new.id::text, v_name,
        jsonb_build_object(
          'before', jsonb_build_object(
            'owner', nullif(current_setting('zentra.audit_old_owner', true), '')),
          'after', jsonb_build_object('owner', v_name)));
    elsif old.role = 'owner'
      and current_setting('policydesk.ownership_transfer', true) = new.workspace_id::text
    then
      -- A transfer is one entry, written when the new owner is set just after this.
      perform set_config('zentra.audit_old_owner', v_name, true);
    else
      perform public.audit_record(
        new.workspace_id, 'member.role_changed', 'member', new.id::text, v_name,
        public.audit_changes(to_jsonb(old), to_jsonb(new), '{role}'));
    end if;
  end if;

  -- The same email signed in with another account and took over the membership.
  if new.user_id is distinct from old.user_id and new.user_id is not null
    and old.status <> 'invited'
  then
    perform public.audit_record(
      new.workspace_id, 'member.account_relinked', 'member', new.id::text, v_name,
      jsonb_build_object(
        'before', jsonb_build_object('account_id', old.user_id),
        'after', jsonb_build_object('account_id', new.user_id)));
  end if;
  return null;
end;
$$;

create trigger audit_capture_memberships
  after insert or update of role, status, user_id on public.workspace_memberships
  for each row execute function public.audit_membership();
-- Before the row goes, so the person's name can still be read.
create trigger audit_capture_memberships_removed
  before delete on public.workspace_memberships
  for each row execute function public.audit_membership();

-- A person's name is their account's own, changed through the auth service. One entry goes to each
-- workspace they are active in, so "rename, act, rename back" shows. An email address is never a name.
create function public.audit_member_renamed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text := coalesce(
    nullif(btrim(old.raw_user_meta_data ->> 'full_name'), ''),
    nullif(btrim(old.raw_user_meta_data ->> 'name'), ''));
  v_new text := coalesce(
    nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(btrim(new.raw_user_meta_data ->> 'name'), ''));
  v_member record;
begin
  if v_old is not distinct from v_new then
    return null;
  end if;
  v_old := left(coalesce(v_old, 'Unnamed member'), 200);
  v_new := left(coalesce(v_new, 'Unnamed member'), 200);
  perform set_config('zentra.audit_self', new.id::text, true);
  for v_member in
    select id, workspace_id from public.workspace_memberships
    where user_id = new.id and status = 'active'
    order by workspace_id
  loop
    perform public.audit_record(
      v_member.workspace_id, 'member.renamed', 'member', v_member.id::text, v_new,
      jsonb_build_object(
        'before', jsonb_build_object('name', v_old), 'after', jsonb_build_object('name', v_new)));
  end loop;
  perform set_config('zentra.audit_self', '', true);
  return null;
end;
$$;

-- Named to run before "sync_profile_display_name", so the entry's actor still has the old name.
create trigger audit_member_renamed
  after update of raw_user_meta_data on auth.users
  for each row execute function public.audit_member_renamed();

-- Join codes and API keys ------------------------------------------------------------------------

-- Never the code, its hash or ciphertext.
create function public.audit_join_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform public.audit_record(
      new.workspace_id, 'join_code.created', 'join_code', new.id::text, '',
      jsonb_strip_nulls(jsonb_build_object('expires_at', new.expires_at)));
  elsif tg_op = 'UPDATE' then
    if old.revoked_at is null and new.revoked_at is not null then
      perform public.audit_record(new.workspace_id, 'join_code.revoked', 'join_code', new.id::text, '');
    end if;
  elsif old.revoked_at is null then
    perform public.audit_capture(old.workspace_id, 'join_code.revoked', 'join_code', old.id::text, '');
  end if;
  return null;
end;
$$;

create trigger audit_capture_join_codes
  after insert or delete or update of revoked_at on public.workspace_join_codes
  for each row execute function public.audit_join_code();

-- Never the key, its hash or its prefix.
create function public.audit_api_key()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.api_keys%rowtype;
  v_details jsonb;
begin
  if tg_op = 'DELETE' then
    v_row := old;
  else
    v_row := new;
  end if;
  v_details := jsonb_strip_nulls(jsonb_build_object(
    'scopes', public.audit_names(v_row.scopes), 'scopes_total', cardinality(v_row.scopes),
    'expires_at', v_row.expires_at));
  if tg_op = 'INSERT' then
    perform public.audit_record(
      new.workspace_id, 'api_key.created', 'api_key', new.id::text, new.name, v_details);
  elsif tg_op = 'UPDATE' then
    if old.revoked_at is null and new.revoked_at is not null then
      perform public.audit_record(
        new.workspace_id, 'api_key.revoked', 'api_key', new.id::text, new.name, v_details);
    end if;
  elsif old.revoked_at is null then
    perform public.audit_capture(
      old.workspace_id, 'api_key.revoked', 'api_key', old.id::text, old.name, v_details);
  end if;
  return null;
end;
$$;

create trigger audit_capture_api_keys
  after insert or delete or update of revoked_at on public.api_keys
  for each row execute function public.audit_api_key();

-- Workspace settings -----------------------------------------------------------------------------

create function public.audit_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform public.audit_capture(
      old.id, 'workspace.deleted', 'workspace', old.id::text, old.name);
    return old;
  end if;
  if tg_op = 'INSERT' then
    perform public.audit_record(new.id, 'workspace.created', 'workspace', new.id::text, new.name);
    return null;
  end if;
  if new.name is distinct from old.name then
    perform public.audit_record(
      new.id, 'workspace.renamed', 'workspace', new.id::text, new.name,
      public.audit_changes(to_jsonb(old), to_jsonb(new), '{name}'));
  end if;
  if new.banner_url is distinct from old.banner_url then
    perform public.audit_record(
      new.id, 'workspace.banner_changed', 'workspace', new.id::text, new.name);
  end if;
  if new.policy_review_enabled is distinct from old.policy_review_enabled
    and current_setting('zentra.audit_bulk', true) is distinct from 'review'
  then
    perform public.audit_record(
      new.id, 'workspace.review_setting_changed', 'workspace', new.id::text, new.name,
      jsonb_build_object(
        'before', jsonb_build_object('enabled', old.policy_review_enabled),
        'after', jsonb_build_object('enabled', new.policy_review_enabled)));
  end if;
  return null;
end;
$$;

create trigger audit_capture_workspaces
  after insert or update on public.workspaces
  for each row execute function public.audit_workspace();
-- Before the row goes, while the owner is still a member of it.
create trigger audit_capture_workspaces_removed
  before delete on public.workspaces
  for each row execute function public.audit_workspace();

-- No row means off.
create function public.audit_scan_review_settings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid;
  v_before boolean := false;
  v_after boolean := false;
  v_name text;
begin
  if tg_op <> 'INSERT' then
    v_workspace := old.workspace_id;
    v_before := old.allow_self_approval;
  end if;
  if tg_op <> 'DELETE' then
    v_workspace := new.workspace_id;
    v_after := new.allow_self_approval;
  end if;
  if v_before is distinct from v_after then
    select name into v_name from public.workspaces where id = v_workspace;
    if tg_op = 'DELETE' then
      perform public.audit_capture(
        v_workspace, 'workspace.self_approval_changed', 'workspace', v_workspace::text, v_name,
        jsonb_build_object(
          'before', jsonb_build_object('enabled', v_before),
          'after', jsonb_build_object('enabled', v_after)));
    else
      perform public.audit_record(
        v_workspace, 'workspace.self_approval_changed', 'workspace', v_workspace::text, v_name,
        jsonb_build_object(
          'before', jsonb_build_object('enabled', v_before),
          'after', jsonb_build_object('enabled', v_after)));
    end if;
  end if;
  return null;
end;
$$;

create trigger audit_capture_scan_review_settings
  after insert or update or delete on public.scan_review_settings
  for each row execute function public.audit_scan_review_settings();

-- One entry for one save, however many rules it changed.
create function public.audit_notification_rules()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid;
  v_name text;
begin
  if tg_op = 'UPDATE' then
    if old.enabled = new.enabled and old.roles = new.roles then
      return null;
    end if;
  end if;
  if tg_op = 'DELETE' then
    v_workspace := old.workspace_id;
  else
    v_workspace := new.workspace_id;
  end if;
  if current_setting('zentra.audit_rules', true) is not distinct from v_workspace::text then
    return null;
  end if;
  perform set_config('zentra.audit_rules', v_workspace::text, true);
  select name into v_name from public.workspaces where id = v_workspace;
  if tg_op = 'DELETE' then
    perform public.audit_capture(
      v_workspace, 'workspace.notification_rules_changed', 'workspace', v_workspace::text, v_name);
  else
    perform public.audit_record(
      v_workspace, 'workspace.notification_rules_changed', 'workspace', v_workspace::text, v_name);
  end if;
  return null;
end;
$$;

create trigger audit_capture_notification_rules
  after insert or update or delete on public.workspace_notification_rules
  for each row execute function public.audit_notification_rules();

-- None of these is callable: they run inside triggers and the functions above.
revoke execute on function
  public.audit_request_has_note(),
  public.audit_names(text[]),
  public.audit_policy(),
  public.audit_label_edit(public.policy_labels, public.policy_labels),
  public.audit_policy_label(),
  public.audit_membership(),
  public.audit_member_renamed(),
  public.audit_join_code(),
  public.audit_api_key(),
  public.audit_workspace(),
  public.audit_scan_review_settings(),
  public.audit_notification_rules()
from public, anon, authenticated, service_role;
