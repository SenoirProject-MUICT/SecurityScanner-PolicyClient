-- Workspace audit log capture: GitHub connections and repositories, the GitHub App, scanner
-- settings, security reviews, risk types, training data and history deletion.
--
-- Each trigger writes in the same transaction as the change, so neither happens without the other.
-- A change that alters nothing a person decided writes nothing. Entries hold named fields only:
-- never notes, reasons, definitions, file text, search words or keys.

-- What the server adds about a GitHub change (the webhook's delivery, the login that approved an
-- installation), in the actor's header and believed on the same terms.
create function public.audit_source(p_key text)
returns text
language plpgsql stable
set search_path = ''
as $$
begin
  if auth.uid() is not null or auth.role() is distinct from 'service_role' then
    return null;
  end if;
  return left(((nullif(current_setting('request.headers', true), '')::jsonb
    ->> 'x-zentra-actor')::jsonb) ->> p_key, 80);
exception when others then
  return null;
end;
$$;

-- A GitHub entry's details, with the delivery when a webhook caused it. The ID comes from a request
-- header, so anything that does not look like one is left out.
create function public.audit_github(p_details jsonb)
returns jsonb
language sql stable
set search_path = ''
as $$
  select p_details || case
    when public.audit_source('delivery_id') ~ '^[0-9A-Za-z-]{1,64}$'
      then jsonb_build_object('delivery_id', public.audit_source('delivery_id'))
    else '{}'::jsonb
  end;
$$;

create function public.audit_repository_connection()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.repository_connections;
  v_action text;
  v_details jsonb;
  v_kind text;
  v_reason text;
begin
  if tg_op = 'DELETE' then
    v_row := old;
  else
    v_row := new;
  end if;
  v_details := jsonb_build_object('account', left(v_row.account_login, 80));
  if tg_op = 'INSERT' then
    v_action := 'github.connected';
    v_details := v_details
      || jsonb_strip_nulls(jsonb_build_object('approved_by', public.audit_source('approved_by')));
  elsif tg_op = 'DELETE' then
    v_action := 'github.disconnected';
    select actor.kind into v_kind from public.audit_actor() as actor;
    -- A reinstalled App replaces the account's earlier row: nobody chose to disconnect.
    v_reason := case
      when v_kind = 'webhook' then 'app_uninstalled'
      when v_kind = 'user' and not exists (
        select 1 from public.repository_connections
        where workspace_id = v_row.workspace_id and id <> v_row.id
          and lower(account_login) = lower(v_row.account_login)
      ) then 'disconnected_by_user'
    end;
    v_details := v_details || jsonb_strip_nulls(jsonb_build_object('reason', v_reason));
  elsif old.status is distinct from new.status then
    v_action := case new.status when 'suspended' then 'github.suspended' else 'github.unsuspended' end;
  else
    return null;
  end if;
  perform public.audit_capture(
    v_row.workspace_id, v_action, 'github_connection', v_row.id::text, v_row.account_login,
    public.audit_github(v_details));
  return null;
end;
$$;

create trigger audit_repository_connections
  after insert or update of status or delete on public.repository_connections
  for each row execute function public.audit_repository_connection();

-- A repository is linked while it has a connection and is followed.
create function public.audit_repository()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.repositories;
  v_before boolean := false;
  v_after boolean := false;
  v_actor uuid;
  v_headers text;
  v_stranger boolean;
  v_details jsonb := '{}';
begin
  if tg_op <> 'INSERT' then
    v_before := old.connection_id is not null and old.is_linked;
    v_row := old;
  end if;
  if tg_op <> 'DELETE' then
    v_after := new.connection_id is not null and new.is_linked;
    v_row := new;
  end if;
  if v_before = v_after then
    return null;
  end if;
  -- Disconnecting detaches every repository: the one "github.disconnected" entry says so.
  if tg_op = 'UPDATE' and new.connection_id is null
    and new.disconnected_reason = 'account_disconnected'
  then
    return null;
  end if;
  -- GitHub took it away. Whoever pressed Sync, if anyone, only found that out.
  if tg_op = 'UPDATE' and old.connection_id is not null and new.connection_id is null
    and new.disconnected_reason = 'repository_removed'
  then
    v_details := jsonb_build_object('reason', 'removed_on_github');
  end if;
  -- A request for one workspace can take a repository away from another, whose log must not name
  -- someone who was never in it.
  select actor.user_id into v_actor from public.audit_actor() as actor;
  v_stranger := v_actor is not null and not exists (
    select 1 from public.workspace_memberships
    where workspace_id = v_row.workspace_id and user_id = v_actor)
    -- An API key's ID stands where a person's would, and acts for the workspace that owns it.
    and not exists (
      select 1 from public.api_keys
      where workspace_id = v_row.workspace_id and id = v_actor);
  if v_stranger then
    v_headers := current_setting('request.headers', true);
    perform set_config(
      'request.headers',
      jsonb_build_object('x-zentra-actor', jsonb_build_object('kind', 'system')::text)::text, true);
  end if;
  perform public.audit_capture(
    v_row.workspace_id,
    case when v_after then 'github.repository_linked' else 'github.repository_unlinked' end,
    'repository', v_row.id::text, v_row.full_name, public.audit_github(v_details));
  if v_stranger then
    perform set_config('request.headers', coalesce(v_headers, ''), true);
  end if;
  return null;
end;
$$;

create trigger audit_repositories
  after insert or update of connection_id, is_linked or delete on public.repositories
  for each row execute function public.audit_repository();

-- Every text value cut to 200 characters. An admin can write any length directly, and an entry that
-- is too large would stop the change, including the one that clears it.
create function public.audit_shorten(p_values jsonb)
returns jsonb
language sql immutable
set search_path = ''
as $$
  select coalesce(
    jsonb_object_agg(key, case
      when jsonb_typeof(value) = 'string' then to_jsonb(left(value #>> '{}', 200))
      else value
    end),
    '{}'::jsonb)
  from jsonb_each(p_values);
$$;

-- Admins can write these settings with their own token, so inserts, updates and deletes all count.
-- A missing row means the defaults. Detection results and timestamps are not settings.
create function public.audit_scanner_settings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_repository uuid;
  v_workspace uuid;
  v_name text;
  v_old jsonb := '{"workflow_path": null, "check_name": null, "artifact_name": null, "version": null}';
  v_new jsonb := v_old;
  v_old_trust boolean := true;
  v_new_trust boolean := true;
  v_changes jsonb;
begin
  if tg_op <> 'INSERT' then
    v_repository := old.repository_id;
    v_old_trust := old.trust_default_branch_only;
    v_old := jsonb_build_object(
      'workflow_path', old.workflow_path_override, 'check_name', old.check_name,
      'artifact_name', nullif(old.artifact_name, 'skillscan-record'), 'version', old.scanner_version);
  end if;
  if tg_op <> 'DELETE' then
    v_repository := new.repository_id;
    v_new_trust := new.trust_default_branch_only;
    v_new := jsonb_build_object(
      'workflow_path', new.workflow_path_override, 'check_name', new.check_name,
      'artifact_name', nullif(new.artifact_name, 'skillscan-record'), 'version', new.scanner_version);
  end if;
  select workspace_id, full_name into v_workspace, v_name
  from public.repositories where id = v_repository;
  -- Removed with its repository (history or workspace deletion): that entry says enough.
  if not found and tg_op = 'DELETE' then
    return null;
  end if;
  if v_old_trust is distinct from v_new_trust then
    perform public.audit_capture(
      v_workspace, 'scanner.trust_changed', 'repository', v_repository::text, v_name,
      jsonb_build_object(
        'before', jsonb_build_object('enabled', v_old_trust),
        'after', jsonb_build_object('enabled', v_new_trust)));
  end if;
  v_changes := public.audit_changes(
    v_old, v_new, array['workflow_path', 'check_name', 'artifact_name', 'version']);
  if v_changes -> 'after' <> '{}'::jsonb then
    -- Compared in full above, shortened only for the entry.
    perform public.audit_capture(
      v_workspace, 'scanner.settings_changed', 'repository', v_repository::text, v_name,
      jsonb_build_object(
        'before', public.audit_shorten(v_changes -> 'before'),
        'after', public.audit_shorten(v_changes -> 'after')));
  end if;
  return null;
end;
$$;

create trigger audit_repository_scanner_settings
  after insert or delete
    or update of workflow_path_override, check_name, artifact_name, scanner_version,
      trust_default_branch_only
  on public.repository_scanner_settings
  for each row execute function public.audit_scanner_settings();

create function public.audit_person(p_workspace_id uuid, p_user_id uuid)
returns text
language sql stable
set search_path = ''
as $$
  select case when p_user_id is not null
    then public.audit_actor_name(p_workspace_id, 'user', p_user_id) end;
$$;

-- {"risk_keys": the first 20, "risk_keys_total": how many there are}.
create function public.audit_risk_keys(p_keys jsonb)
returns jsonb
language sql immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'risk_keys',
    coalesce(jsonb_agg(left(item.key, 80) order by item.position)
      filter (where item.position <= 20), '[]'::jsonb),
    'risk_keys_total', count(*))
  from jsonb_array_elements_text(p_keys) with ordinality as item (key, position);
$$;

-- Reviews are recorded from their own history, which only the database's functions can write, and
-- only for what a person did: automatic assignment, carrying a decision over and superseding are
-- not anyone's action.
create function public.audit_scan_review_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label text;
  v_previous jsonb;
  v_before jsonb := '{}';
  v_after jsonb := '{}';
  v_details jsonb;
  v_self boolean := coalesce((new.details ->> 'self_approval')::boolean, false);
begin
  select left(coalesce(repo.name, ''), 180) || coalesce(' #' || review.pr_number, '') into v_label
  from public.scan_reviews as review
  left join public.repositories as repo on repo.id = review.repository_id
  where review.id = new.review_id;

  if new.kind in ('taken', 'reassigned') then
    v_details := jsonb_build_object(
      'before', jsonb_build_object('assignee', public.audit_person(
        new.workspace_id, (new.details ->> 'previous_assignee_id')::uuid)),
      'after', jsonb_build_object('assignee', public.audit_person(
        new.workspace_id, (new.details ->> 'assignee_id')::uuid)));
  elsif new.kind = 'completed' then
    v_details := jsonb_build_object(
      'decision', new.details -> 'decision', 'severity', new.details -> 'severity',
      'self_approval', v_self)
      || public.audit_risk_keys(new.details -> 'risk_type_keys');
  else
    select event.details into v_previous from public.scan_review_events as event
    where event.review_id = new.review_id and event.kind in ('completed', 'edited')
      and event.id < new.id
    order by event.id desc limit 1;
    v_before := public.audit_changes(v_previous, new.details, array['decision', 'severity']);
    v_after := v_before -> 'after';
    v_before := v_before -> 'before';
    if array(select jsonb_array_elements_text(v_previous -> 'risk_type_keys') order by 1)
      is distinct from
        array(select jsonb_array_elements_text(new.details -> 'risk_type_keys') order by 1)
    then
      v_before := v_before || public.audit_risk_keys(coalesce(v_previous -> 'risk_type_keys', '[]'));
      v_after := v_after || public.audit_risk_keys(new.details -> 'risk_type_keys');
    end if;
    v_details := jsonb_build_object('before', v_before, 'after', v_after, 'self_approval', v_self);
    if not v_after ? 'decision' then
      v_details := v_details || jsonb_build_object('decision', new.details -> 'decision');
    end if;
    -- The reason is never copied; only that it was the one thing edited.
    if v_after = '{}'::jsonb and v_previous ->> 'reason' is distinct from new.details ->> 'reason'
    then
      v_details := v_details || jsonb_build_object('reason_changed', true);
    end if;
  end if;
  perform public.audit_capture(
    new.workspace_id,
    case new.kind
      when 'taken' then 'review.taken'
      when 'reassigned' then 'review.reassigned'
      when 'completed' then 'review.decided'
      else 'review.decision_edited'
    end,
    'scan_review', new.review_id::text, v_label, v_details);
  return null;
end;
$$;

create trigger audit_scan_review_events
  after insert on public.scan_review_events
  for each row when (new.kind in ('taken', 'reassigned', 'completed', 'edited'))
  execute function public.audit_scan_review_event();

-- The default risk types a new workspace starts with are nobody's addition.
create function public.audit_scan_risk_type()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text;
begin
  if tg_op = 'INSERT' then
    if new.custom then
      v_action := 'risk_type.added';
    end if;
  elsif old.removed_version is null and new.removed_version is not null then
    v_action := 'risk_type.removed';
  end if;
  if v_action is not null then
    perform public.audit_capture(
      new.workspace_id, v_action, 'risk_type', new.key, new.name,
      jsonb_build_object('key', new.key));
  end if;
  return null;
end;
$$;

create trigger audit_scan_risk_types
  after insert or update of removed_version on public.scan_risk_types
  for each row execute function public.audit_scan_risk_type();

-- No row means "keep forever", which is what a null number of days means too.
create function public.audit_training_settings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid;
  v_old integer;
  v_new integer;
begin
  if tg_op <> 'INSERT' then
    v_workspace := old.workspace_id;
    v_old := old.retention_days;
  end if;
  if tg_op <> 'DELETE' then
    v_workspace := new.workspace_id;
    v_new := new.retention_days;
  end if;
  if v_old is distinct from v_new then
    perform public.audit_capture(
      v_workspace, 'training.retention_changed', 'workspace', v_workspace::text,
      (select name from public.workspaces where id = v_workspace),
      jsonb_build_object(
        'before', jsonb_build_object('days', v_old), 'after', jsonb_build_object('days', v_new)));
  end if;
  return null;
end;
$$;

create trigger audit_training_settings
  after insert or update of retention_days or delete on public.training_settings
  for each row execute function public.audit_training_settings();

create function public.audit_training_sample()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.audit_capture(
    new.workspace_id,
    case when new.excluded then 'training.sample_excluded' else 'training.sample_included' end,
    'training_sample', new.id::text, '');
  return null;
end;
$$;

create trigger audit_training_samples
  after update of excluded on public.training_samples
  for each row when (old.excluded is distinct from new.excluded)
  execute function public.audit_training_sample();

-- The download's own row is written before the first byte is sent, so the entry is too.
create function public.audit_training_download()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.audit_capture(
    new.workspace_id, 'training.downloaded', 'workspace', new.workspace_id::text,
    (select name from public.workspaces where id = new.workspace_id),
    jsonb_build_object(
      'format', new.format,
      'count', new.sample_count,
      'filters', jsonb_strip_nulls(jsonb_build_object(
        'decision', left(new.filters ->> 'decision', 80),
        'risk_type', left(new.filters ->> 'risk_type', 80),
        'severity', left(new.filters ->> 'severity', 80),
        'disagreements_only', new.filters -> 'disagreements_only',
        'repository_id', left(new.filters ->> 'repository_id', 80),
        'reviewer_id', left(new.filters ->> 'reviewer_id', 80),
        -- Stored as instants, the upper one exclusive; the entry holds the days that were chosen.
        'from_date', left(new.filters ->> 'decided_from', 10),
        'to_date', to_char(
          (new.filters ->> 'decided_before')::timestamptz at time zone 'UTC' - interval '1 day',
          'YYYY-MM-DD')))));
  return null;
end;
$$;

create trigger audit_training_downloads
  after insert on public.training_downloads
  for each row execute function public.audit_training_download();

-- One entry for the whole deletion: what goes with the repository is not recorded piece by piece.
create function public.audit_history_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.audit_capture(
    new.workspace_id, 'repository.history_deleted', 'repository', new.repository_id::text,
    new.repository_full_name, jsonb_build_object('review_count', cardinality(new.review_ids)));
  return null;
end;
$$;

create trigger audit_repository_history_deletions
  after insert on public.repository_history_deletions
  for each row execute function public.audit_history_deletion();

-- An App made by the first-run wizard belongs to no workspace.
create function public.audit_github_app()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.workspace_id is null or (tg_op = 'UPDATE' and old.app_id = new.app_id) then
    return null;
  end if;
  perform public.audit_capture(new.workspace_id, 'github.app_created', 'github_app', null, new.name);
  return null;
end;
$$;

create trigger audit_github_app_credentials
  after insert or update of app_id on public.github_app_credentials
  for each row execute function public.audit_github_app();

revoke execute on function
  public.audit_source(text),
  public.audit_github(jsonb),
  public.audit_shorten(jsonb),
  public.audit_repository_connection(),
  public.audit_repository(),
  public.audit_scanner_settings(),
  public.audit_person(uuid, uuid),
  public.audit_risk_keys(jsonb),
  public.audit_scan_review_event(),
  public.audit_scan_risk_type(),
  public.audit_training_settings(),
  public.audit_training_sample(),
  public.audit_training_download(),
  public.audit_history_deletion(),
  public.audit_github_app()
from public, anon, authenticated, service_role;

-- Every workspace that already exists gets one true entry saying when recording began. Older
-- history stays where it is.

-- Recording begins.
do $$
begin
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'service_role')::text, true);
  perform set_config(
    'request.headers',
    jsonb_build_object('x-zentra-actor', jsonb_build_object('kind', 'system')::text)::text, true);
  perform public.audit_record(
    workspace.id, 'workspace.audit_started', 'workspace', workspace.id::text, workspace.name)
  from public.workspaces as workspace;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.headers', '', true);
end;
$$;
