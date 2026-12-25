-- Workspace audit log: who changed what in a workspace. Entries are added and never changed.
--
-- Nothing is captured yet. The capture migrations that follow add triggers to the covered tables;
-- each trigger function must be "security definer set search_path = ''" and call audit_capture.
-- A trigger that cannot write its entry fails the change with it.
--
-- The lock: no role that the API or a browser uses may insert, update, delete or truncate; triggers
-- refuse update, delete and truncate for everyone else, in replica mode too. The database owner and
-- a superuser can still disable the triggers or drop the table.
--
-- No foreign keys: deleting a workspace or an account must not reach the log.

-- The one list of actions. A new action is added here, with its category.
create function public.audit_category(p_action text)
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
      'member.ownership_transferred', 'member.account_relinked') then 'members'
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

create table public.workspace_audit_log (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,
  occurred_at timestamptz not null default now(),
  actor_kind text not null check (actor_kind in ('user', 'webhook', 'system', 'api_key', 'unknown')),
  actor_id uuid,
  actor_name text not null check (char_length(actor_name) <= 200),
  -- The workspace role held when acting; null for anyone without one.
  actor_role text check (char_length(actor_role) <= 40),
  category text not null,
  action text not null,
  outcome text not null default 'succeeded' check (outcome in ('started', 'succeeded', 'failed')),
  target_type text not null check (char_length(target_type) <= 40),
  target_id text check (char_length(target_id) <= 200),
  target_label text not null default '' check (char_length(target_label) <= 200),
  -- Built from named fields, never a whole row: no secrets, file or policy text, or typed reasons.
  details jsonb not null default '{}'
    check (jsonb_typeof(details) = 'object' and octet_length(details::text) <= 8192),
  operation_id uuid,
  request_id text check (char_length(request_id) <= 64),
  constraint workspace_audit_log_action
    check (category is not distinct from public.audit_category(action)),
  constraint workspace_audit_log_operation
    check (outcome = 'succeeded' or operation_id is not null)
);

create index workspace_audit_log_time_idx
  on public.workspace_audit_log (workspace_id, occurred_at desc, id desc);
create index workspace_audit_log_actor_idx
  on public.workspace_audit_log (workspace_id, actor_id, occurred_at desc, id desc);
create index workspace_audit_log_category_idx
  on public.workspace_audit_log (workspace_id, category, occurred_at desc, id desc);
-- One "started" and at most one outcome for each operation.
create unique index workspace_audit_log_operation_idx
  on public.workspace_audit_log (operation_id, (outcome = 'started'))
  where operation_id is not null;

create function public.prevent_workspace_audit_changes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'The workspace audit log cannot be changed.'
    using errcode = 'insufficient_privilege';
end;
$$;

create trigger workspace_audit_log_no_change
  before update or delete on public.workspace_audit_log
  for each row execute function public.prevent_workspace_audit_changes();
create trigger workspace_audit_log_no_truncate
  before truncate on public.workspace_audit_log
  for each statement execute function public.prevent_workspace_audit_changes();
alter table public.workspace_audit_log enable always trigger workspace_audit_log_no_change;
alter table public.workspace_audit_log enable always trigger workspace_audit_log_no_truncate;

alter table public.workspace_audit_log enable row level security;
revoke all on table public.workspace_audit_log from public, anon, authenticated, service_role;
revoke all on sequence public.workspace_audit_log_id_seq
  from public, anon, authenticated, service_role;
grant select on table public.workspace_audit_log to authenticated;

create policy workspace_audit_log_read on public.workspace_audit_log
  for select to authenticated using (
    workspace_id in (
      select member.workspace_id from public.workspace_memberships as member
      where member.user_id = (select auth.uid())
        and member.status = 'active' and member.role in ('owner', 'security_admin')
    )
  );

-- Who is acting. A person's own token decides on its own, whatever the request says. The server,
-- with the service role, names the actor in the "x-zentra-actor" request header:
--   {"kind": "user" | "webhook" | "system" | "api_key", "user_id": uuid | null, "request_id": text | null}
-- Anything else is "unknown", never an error: a bad header must not stop the change.
create function public.audit_actor(out kind text, out user_id uuid, out request_id text)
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
    elsif v_header ->> 'kind' in ('webhook', 'system', 'api_key') then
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

-- What the actor was in a workspace before this transaction first changed their membership, so that
-- an entry written after an ownership transfer or a departure still shows the role and name they
-- acted with: {"role": text | null, "name": text | null}, or null if nothing has changed.
create function public.audit_actor_before(p_workspace_id uuid)
returns jsonb
language sql stable
set search_path = ''
as $$
  select nullif(current_setting('zentra.audit_actor_before', true), '')::jsonb -> p_workspace_id::text;
$$;

-- Not a capture trigger: it writes no entry, only notes the above for this transaction.
create function public.audit_remember_actor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select actor.user_id from public.audit_actor() as actor);
  v_seen jsonb := coalesce(nullif(current_setting('zentra.audit_actor_before', true), ''), '{}')::jsonb;
  v_workspace uuid;
  v_user uuid;
  v_before jsonb;
begin
  if tg_op = 'INSERT' then
    v_workspace := new.workspace_id;
    v_user := new.user_id;
    v_before := jsonb_build_object('role', null, 'name', null);
  elsif tg_op = 'UPDATE' and new.user_id = v_actor and old.user_id is distinct from v_actor then
    -- The row moves to the actor (a relinked account): they held nothing through it before.
    v_workspace := new.workspace_id;
    v_user := new.user_id;
    v_before := jsonb_build_object('role', null, 'name', null);
  else
    v_workspace := old.workspace_id;
    v_user := old.user_id;
    v_before := jsonb_build_object(
      'role', case when old.status = 'active' then old.role end, 'name', old.display_name);
  end if;
  -- Only the first change counts: what follows in the same transaction starts from it.
  if v_user = v_actor and not v_seen ? v_workspace::text then
    perform set_config(
      'zentra.audit_actor_before',
      (v_seen || jsonb_build_object(v_workspace::text, v_before))::text, true);
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- Named to run before any capture trigger on this table. An insert is noted afterwards, so that an
-- upsert which only updates is not taken for a new member.
create trigger audit_0_remember_actor_added
  after insert on public.workspace_memberships
  for each row execute function public.audit_remember_actor();
create trigger audit_0_remember_actor_changed
  before update of role, status, display_name, user_id on public.workspace_memberships
  for each row execute function public.audit_remember_actor();
create trigger audit_0_remember_actor_removed
  before delete on public.workspace_memberships
  for each row execute function public.audit_remember_actor();

create function public.audit_actor_role(p_workspace_id uuid, p_user_id uuid)
returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v_before jsonb := public.audit_actor_before(p_workspace_id);
begin
  if p_user_id is null then
    return null;
  end if;
  if v_before is not null then
    return v_before ->> 'role';
  end if;
  return (select member.role from public.workspace_memberships as member
    where member.workspace_id = p_workspace_id and member.user_id = p_user_id
      and member.status = 'active');
end;
$$;

-- The person's name as it is now; it stays in the entry after they leave or are deleted. Profile and
-- membership names both fall back to the start of the email address when the account has no name, and
-- no part of an email is stored: only the account's own name says whether there is a real one.
create function public.audit_actor_name(p_workspace_id uuid, p_kind text, p_user_id uuid)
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
    (2, public.audit_actor_before(p_workspace_id) ->> 'name'),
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

-- {"before": …, "after": …} holding only those of the named fields whose value differs.
create function public.audit_changes(p_old jsonb, p_new jsonb, p_fields text[])
returns jsonb
language sql immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'before', coalesce(jsonb_object_agg(field, p_old -> field), '{}'::jsonb),
    'after', coalesce(jsonb_object_agg(field, p_new -> field), '{}'::jsonb))
  from unnest(p_fields) as field
  where (p_old -> field) is distinct from (p_new -> field);
$$;

-- The only insert. Internal: granted to nobody, so it runs only inside "security definer" functions.
create function public.audit_record(
  p_workspace_id uuid,
  p_action text,
  p_target_type text,
  p_target_id text,
  p_target_label text,
  p_details jsonb default '{}',
  p_outcome text default 'succeeded',
  p_operation_id uuid default null
)
returns bigint
language sql
security definer
set search_path = ''
as $$
  insert into public.workspace_audit_log (
    workspace_id, actor_kind, actor_id, actor_name, actor_role, category, action, outcome,
    target_type, target_id, target_label, details, operation_id, request_id)
  select
    p_workspace_id, actor.kind, actor.user_id,
    public.audit_actor_name(p_workspace_id, actor.kind, actor.user_id),
    public.audit_actor_role(p_workspace_id, actor.user_id),
    public.audit_category(p_action), p_action, p_outcome,
    p_target_type, left(p_target_id, 200), left(coalesce(p_target_label, ''), 200),
    coalesce(p_details, '{}'::jsonb), p_operation_id, actor.request_id
  from public.audit_actor() as actor
  returning id;
$$;

-- What capture triggers call. Rows removed by a workspace's deletion cascade are skipped, leaving
-- the one "workspace.deleted" entry.
create function public.audit_capture(
  p_workspace_id uuid,
  p_action text,
  p_target_type text,
  p_target_id text,
  p_target_label text,
  p_details jsonb default '{}'
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A missing workspace ID is not a cascade: it falls through and fails the change.
  if p_workspace_id is not null and p_action <> 'workspace.deleted'
    and not exists (select 1 from public.workspaces where id = p_workspace_id)
  then
    return;
  end if;
  perform public.audit_record(
    p_workspace_id, p_action, p_target_type, p_target_id, p_target_label, p_details);
end;
$$;

-- What the server calls for the things a trigger cannot see: a read that reveals or exports, and
-- work on GitHub, which gets "started" before the call and "succeeded" or "failed" after it under
-- one operation ID. Only these actions; everything else is captured from the tables.
create function public.record_audit_event(
  p_workspace_id uuid,
  p_action text,
  p_target_type text,
  p_target_id text default null,
  p_target_label text default '',
  p_details jsonb default '{}',
  p_outcome text default 'succeeded',
  p_operation_id uuid default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_two_steps boolean := p_action in (
    'pull_request.merged', 'pull_request.closed', 'pull_request.reopened', 'scanner.setup_pr_opened');
begin
  if not v_two_steps
    and p_action not in ('join_code.revealed', 'audit.exported', 'github.app_created')
  then
    raise exception 'The server cannot record this action.' using errcode = 'check_violation';
  end if;
  if v_two_steps is distinct from (p_operation_id is not null)
    or (not v_two_steps and p_outcome is distinct from 'succeeded')
  then
    raise exception 'This action and its outcome do not match.' using errcode = 'check_violation';
  end if;
  if v_two_steps and p_outcome is distinct from 'started' and not exists (
    select 1 from public.workspace_audit_log
    where operation_id = p_operation_id and outcome = 'started'
      and workspace_id = p_workspace_id and action = p_action
  ) then
    raise exception 'This operation was never started.' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.workspaces where id = p_workspace_id) then
    raise exception 'The workspace does not exist.' using errcode = 'check_violation';
  end if;
  return public.audit_record(
    p_workspace_id, p_action, p_target_type, p_target_id, p_target_label, p_details,
    p_outcome, p_operation_id);
end;
$$;

-- Reading runs as the caller, so row level security decides what comes back. A "started" entry is
-- hidden once its outcome exists. p_max_id freezes a download at the entries it counted.
create function public.list_workspace_audit_log(
  p_workspace_id uuid,
  p_actor_id uuid default null,
  p_category text default null,
  p_action text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_q text default null,
  p_after_occurred_at timestamptz default null,
  p_after_id bigint default null,
  p_max_id bigint default null,
  p_limit integer default 50
)
returns setof public.workspace_audit_log
language plpgsql stable
set search_path = ''
-- Plan for the filters actually given, so their indexes are used.
set plan_cache_mode = force_custom_plan
as $$
declare
  -- The search text, with the characters "like" would read as wildcards escaped.
  v_like text := '%' || replace(replace(replace(p_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  return query
  select entry.*
  from public.workspace_audit_log as entry
  where entry.workspace_id = p_workspace_id
    and (p_actor_id is null or entry.actor_id = p_actor_id)
    and (p_category is null or entry.category = p_category)
    and (p_action is null or entry.action = p_action)
    and entry.occurred_at >= coalesce(p_from, '-infinity')
    and entry.occurred_at < coalesce(p_to, 'infinity')
    and (p_q is null or entry.target_label ilike v_like)
    and entry.id <= coalesce(p_max_id, 9223372036854775807)
    and (entry.occurred_at, entry.id) < (
      coalesce(p_after_occurred_at, 'infinity'), coalesce(p_after_id, 9223372036854775807))
    and not (entry.outcome = 'started' and exists (
      select 1 from public.workspace_audit_log as done
      where done.operation_id = entry.operation_id and done.workspace_id = entry.workspace_id
        and done.outcome <> 'started' and done.id <= coalesce(p_max_id, 9223372036854775807)))
  order by entry.occurred_at desc, entry.id desc
  limit p_limit;
end;
$$;

-- How many entries a download would hold (counted up to p_limit), and the newest entry it may hold.
create function public.workspace_audit_log_extent(
  p_workspace_id uuid,
  p_actor_id uuid default null,
  p_category text default null,
  p_action text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_q text default null,
  p_limit integer default 50001
)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_max_id bigint;
begin
  select coalesce(max(id), 0) into v_max_id
  from public.workspace_audit_log where workspace_id = p_workspace_id;
  return jsonb_build_object('max_id', v_max_id, 'rows', (
    select count(*) from public.list_workspace_audit_log(
      p_workspace_id, p_actor_id, p_category, p_action, p_from, p_to, p_q,
      p_max_id => v_max_id, p_limit => p_limit)));
end;
$$;

create function public.list_workspace_audit_people(p_workspace_id uuid)
returns table (id uuid, name text)
language sql stable
set search_path = ''
as $$
  select latest.actor_id, latest.actor_name
  from (
    select distinct on (entry.actor_id) entry.actor_id, entry.actor_name
    from public.workspace_audit_log as entry
    where entry.workspace_id = p_workspace_id and entry.actor_id is not null
    order by entry.actor_id, entry.occurred_at desc, entry.id desc
  ) as latest
  order by lower(latest.actor_name), latest.actor_id;
$$;

revoke execute on function
  public.audit_category(text),
  public.prevent_workspace_audit_changes(),
  public.audit_actor(),
  public.audit_actor_name(uuid, text, uuid),
  public.audit_actor_before(uuid),
  public.audit_remember_actor(),
  public.audit_actor_role(uuid, uuid),
  public.audit_changes(jsonb, jsonb, text[]),
  public.audit_record(uuid, text, text, text, text, jsonb, text, uuid),
  public.audit_capture(uuid, text, text, text, text, jsonb),
  public.record_audit_event(uuid, text, text, text, text, jsonb, text, uuid),
  public.list_workspace_audit_log(
    uuid, uuid, text, text, timestamptz, timestamptz, text, timestamptz, bigint, bigint, integer),
  public.workspace_audit_log_extent(
    uuid, uuid, text, text, timestamptz, timestamptz, text, integer),
  public.list_workspace_audit_people(uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.record_audit_event(uuid, text, text, text, text, jsonb, text, uuid)
to service_role;
grant execute on function
  public.list_workspace_audit_log(
    uuid, uuid, text, text, timestamptz, timestamptz, text, timestamptz, bigint, bigint, integer),
  public.workspace_audit_log_extent(
    uuid, uuid, text, text, timestamptz, timestamptz, text, integer),
  public.list_workspace_audit_people(uuid)
to authenticated;
