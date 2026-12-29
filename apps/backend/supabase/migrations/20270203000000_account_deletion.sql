-- KAN-159 (Plan 6 Account safety, KAN-63 Slice 2):
-- Delete my account lifecycle, blocking-ownership guards, PII scrubbing, and Auth deletion.
--
-- Adds private account-deletion state tables (no email, password, or plaintext tokens stored),
-- hardens ownership guards against concurrent races and direct Auth cascade deletion, keeps
-- historical locked workspace audit entries intact, scrubs mutable attribution to 'Deleted account',
-- revokes personal sessions/API keys/invites/join codes/proofs atomically, and exposes
-- service-only RPCs for pre-flight, confirmation, acceptance, retryable cleanup, and receipts.

-- 1) Indexes and nullable attribution column ---------------------------------------------------

create index if not exists api_keys_created_by_active_idx
  on public.api_keys (created_by)
  where created_by is not null and revoked_at is null;

alter table public.repository_history_deletions
  alter column deleted_by drop not null;

-- 2) Private account deletion tables (no FK from jobs to auth.users so receipt survives) -------

create schema if not exists private;

create table private.account_deletion_confirmations (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token_digest text not null unique check (token_digest ~ '^[0-9a-f]{64}$'),
  revision bigint not null check (revision >= 1),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  check (expires_at > created_at)
);

create table private.account_deletion_jobs (
  user_id uuid primary key,
  generation integer not null default 1 check (generation >= 1),
  state text not null check (state in ('deleting', 'storage_cleaned', 'deleted')),
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 128),
  status_token_digest text not null unique check (status_token_digest ~ '^[0-9a-f]{64}$'),
  receipt_expires_at timestamptz not null,
  revoked_key_count integer not null default 0 check (revoked_key_count >= 0),
  removed_membership_count integer not null default 0 check (removed_membership_count >= 0),
  revoked_session_count integer not null default 0 check (revoked_session_count >= 0),
  attempts integer not null default 0 check (attempts >= 0),
  lease_token uuid,
  lease_expires_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  last_error_type text check (last_error_type is null or char_length(last_error_type) <= 80),
  created_at timestamptz not null default now(),
  storage_cleaned_at timestamptz,
  auth_deleted_at timestamptz,
  completed_at timestamptz
);

create index account_deletion_jobs_due_idx
  on private.account_deletion_jobs (next_attempt_at, created_at)
  where state <> 'deleted';

create index account_deletion_jobs_receipt_expiry_idx
  on private.account_deletion_jobs (receipt_expires_at);

alter table private.account_deletion_confirmations enable row level security;
alter table private.account_deletion_jobs enable row level security;

revoke all on private.account_deletion_confirmations, private.account_deletion_jobs
  from public, anon, authenticated, service_role;

-- 3) Private preview helper (deterministic revision & blockers across all lifecycle states) ----

create function private.account_deletion_preview_data(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_is_platform_owner boolean;
  v_blockers jsonb := '[]'::jsonb;
  v_key_count integer := 0;
  v_workspace_count integer := 0;
  v_membership_sig text := '';
  v_transfer_sig text := '';
  v_revision bigint;
  v_has_mfa boolean := false;
begin
  select exists (
    select 1
    from public.platform_setup
    where singleton and owner_id = p_user
  ) into v_is_platform_owner;

  if v_is_platform_owner then
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('kind', 'platform_owner'));
  end if;

  select v_blockers || coalesce(
    jsonb_agg(
      jsonb_build_object(
        'kind', 'workspace_owner',
        'workspaceId', w.id,
        'name', w.name,
        'state', w.lifecycle_state
      )
      order by w.id
    ),
    '[]'::jsonb
  )
  into v_blockers
  from public.workspace_memberships as m
  join public.workspaces as w on w.id = m.workspace_id
  where m.user_id = p_user
    and m.role = 'owner'
    and m.status = 'active';

  select count(*)::integer
  into v_key_count
  from public.api_keys
  where created_by = p_user
    and revoked_at is null
    and expires_at > now();

  select count(distinct workspace_id)::integer
  into v_workspace_count
  from public.workspace_memberships
  where user_id = p_user;

  select coalesce(
    string_agg(
      m.workspace_id::text || ':' || m.role || ':' || m.status || ':'
      || w.lifecycle_state || ':' || w.lifecycle_revision::text,
      ',' order by m.workspace_id, m.id
    ),
    ''
  )
  into v_membership_sig
  from public.workspace_memberships as m
  join public.workspaces as w on w.id = m.workspace_id
  where m.user_id = p_user;

  select coalesce(
    string_agg(
      t.id::text || ':' || t.status || ':' || t.from_user::text || ':' || t.to_user::text,
      ',' order by t.id
    ),
    ''
  )
  into v_transfer_sig
  from public.platform_owner_transfers as t
  where t.status = 'pending'
    and (t.from_user = p_user or t.to_user = p_user);

  v_revision := (
    ('x' || substr(
      md5(
        v_is_platform_owner::text || '|'
        || v_membership_sig || '|'
        || v_key_count::text || '|'
        || v_transfer_sig
      ),
      1,
      12
    ))::bit(48)::bigint
  ) + 1;

  if to_regclass('auth.mfa_factors') is not null then
    execute 'select exists (select 1 from auth.mfa_factors where user_id = $1 and status = ''verified'')'
      into v_has_mfa
      using p_user;
  end if;

  return jsonb_build_object(
    'canDelete', jsonb_array_length(v_blockers) = 0,
    'blockers', v_blockers,
    'affectedKeyCount', v_key_count,
    'affectedWorkspaceCount', v_workspace_count,
    'revision', v_revision,
    'hasVerifiedMfa', coalesce(v_has_mfa, false)
  );
end;
$$;

revoke all on function private.account_deletion_preview_data(uuid)
  from public, anon, authenticated, service_role;

-- 4) Guard rails at owner, membership, Auth, session, workspace creation, and API key boundaries

-- Tighten enforce_workspace_owner: remove the direct Auth-cascade bypass so deleting an Auth user
-- who still owns an active, deleted, or purging workspace fails inside the database.
create or replace function public.enforce_workspace_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'owner' and old.status = 'active' and (
    tg_op = 'DELETE'
    or new.role <> 'owner'
    or new.status <> 'active'
    or new.workspace_id <> old.workspace_id
  ) then
    if coalesce(current_setting('policydesk.ownership_transfer', true), '') = old.workspace_id::text then
      return case when tg_op = 'DELETE' then old else new end;
    end if;

    -- Lock the parent workspace row so concurrent owner mutations serialize per workspace.
    -- If the workspace row is already gone, this delete is cascading from workspace purge.
    perform 1 from public.workspaces where id = old.workspace_id for update;
    if not found then
      return old;
    end if;

    raise exception 'The workspace owner cannot be removed or demoted. Transfer ownership first.'
      using errcode = 'check_violation';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- Guard raw Auth deletion of a platform owner or active workspace owner before cascade runs.
create function public.prevent_owner_auth_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from public.platform_setup
    where singleton and owner_id = old.id
  ) then
    raise exception 'Transfer platform ownership before deleting this account.'
      using errcode = 'check_violation';
  end if;

  if exists (
    select 1
    from public.workspace_memberships
    where user_id = old.id
      and role = 'owner'
      and status = 'active'
  ) then
    raise exception 'The workspace owner cannot be removed or demoted. Transfer ownership first.'
      using errcode = 'check_violation';
  end if;

  return old;
end;
$$;

revoke all on function public.prevent_owner_auth_deletion()
  from public, anon, authenticated, service_role;

drop trigger if exists prevent_owner_auth_deletion on auth.users;
create trigger prevent_owner_auth_deletion
  before delete on auth.users
  for each row execute function public.prevent_owner_auth_deletion();

-- Prevent granting, activating, or reattaching workspace roles to an account being deleted.
-- Lock parent rows in the same order as accept_account_deletion (workspaces -> auth.users) so a
-- concurrent deletion and grant serialize, then recheck private.account_deletion_jobs in a fresh
-- statement under READ COMMITTED.
create function public.prevent_deleting_account_membership_grant()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.user_id is null then
    return new;
  end if;

  if new.workspace_id is not null then
    perform 1 from public.workspaces where id = new.workspace_id for share;
  end if;
  perform 1 from auth.users where id = new.user_id for key share;

  if exists (
    select 1
    from private.account_deletion_jobs
    where user_id = new.user_id
  ) then
    raise exception 'This account is being deleted.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_deleting_account_membership_grant()
  from public, anon, authenticated, service_role;

drop trigger if exists prevent_deleting_account_membership_grant on public.workspace_memberships;
create trigger prevent_deleting_account_membership_grant
  before insert or update of user_id, role, status on public.workspace_memberships
  for each row execute function public.prevent_deleting_account_membership_grant();

-- Gate live sessions immediately once deletion is accepted.
create or replace function public.check_device_session(
  p_user uuid, p_current uuid, p_label text, p_touch boolean
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  last_seen timestamptz;
begin
  if exists (select 1 from private.account_deletion_jobs where user_id = p_user) then
    return false;
  end if;

  select d.last_active_at into last_seen
  from auth.sessions s left join private.device_sessions d
    on d.session_id = s.id and d.user_id = s.user_id
  where s.id = p_current and s.user_id = p_user
    and (s.not_after is null or s.not_after > now());
  if not found then return false; end if;

  if p_touch and (last_seen is null or last_seen <= now() - interval '5 minutes') then
    begin
      insert into private.device_sessions as d (session_id, user_id, device_label, last_active_at)
      values (p_current, p_user, p_label, now())
      on conflict (session_id) do update set last_active_at = excluded.last_active_at
      where d.user_id = excluded.user_id
        and d.last_active_at <= excluded.last_active_at - interval '5 minutes';
    exception when foreign_key_violation then
      return false;
    end;
  end if;
  return true;
end;
$$;

-- Refuse issuing a new API key for an account that is deleting.
-- Lock parent rows in the same order as accept_account_deletion (workspaces -> auth.users) before
-- checking private.account_deletion_jobs so an in-flight deletion cannot miss a newly inserted key.
create or replace function public.enforce_api_key_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.created_by is not null then
    perform 1 from public.workspaces where id = new.workspace_id for share;
    perform 1 from auth.users where id = new.created_by for key share;
    if exists (
      select 1 from private.account_deletion_jobs where user_id = new.created_by
    ) then
      raise exception 'This account is being deleted.' using errcode = 'check_violation';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('api_keys:' || new.workspace_id::text, 0));
  if (
    select count(*)
    from public.api_keys k
    where k.workspace_id = new.workspace_id
      and k.revoked_at is null
      and k.expires_at > now()
  ) >= 25 then
    raise exception 'A workspace can hold 25 active API keys.' using errcode = 'PT409';
  end if;
  return new;
end;
$$;

-- Allow account deletion to scrub policies.created_by to 'Deleted account' alongside clearing
-- owner_id without bumping policies.version or reopening approval.
create or replace function public.enforce_policy_version_bump()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- What may change without a new version. Every other column is what an approval covers.
  v_bookkeeping constant text[] := array[
    'labels', 'status', 'version', 'updated_at', 'submitted_by', 'submitted_at', 'owner_id',
    'read_confirmation_required', 'read_confirmation_version'
  ];
  v_content_changed boolean;
  v_review_enabled boolean;
begin
  if coalesce(current_setting('policydesk.account_deletion_scrub', true), '') = old.owner_id::text
    and old.owner_id is not null
    and new.owner_id is null
    and new.created_by = 'Deleted account'
    and (to_jsonb(new) - 'owner_id' - 'created_by') = (to_jsonb(old) - 'owner_id' - 'created_by')
  then
    return new;
  end if;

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

-- Allow account deletion to clear announcement author references and scrub created_by_name
-- without changing content or version (audit_announcement ignores metadata-only updates).
create or replace function public.enforce_announcement_rules()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- Allow FK ON DELETE SET NULL when an author's account is removed.
    if pg_trigger_depth() > 1
      and (to_jsonb(new) - 'created_by' - 'updated_by')
        = (to_jsonb(old) - 'created_by' - 'updated_by')
    then
      return new;
    end if;

    -- Allow account deletion to scrub author identity and name snapshot atomically.
    if (
      coalesce(current_setting('policydesk.account_deletion_scrub', true), '') = old.created_by::text
      or coalesce(current_setting('policydesk.account_deletion_scrub', true), '') = old.updated_by::text
    )
      and (to_jsonb(new) - 'created_by' - 'created_by_name' - 'updated_by')
        = (to_jsonb(old) - 'created_by' - 'created_by_name' - 'updated_by')
      and (
        new.created_by_name = old.created_by_name
        or (old.created_by is not null and new.created_by is null and new.created_by_name = 'Deleted account')
      )
    then
      return new;
    end if;

    if new.id is distinct from old.id
      or new.workspace_id is distinct from old.workspace_id
      or new.created_at is distinct from old.created_at
    then
      raise exception 'Announcement identity and scope cannot change.'
        using errcode = 'check_violation';
    end if;

    if new.created_by is distinct from old.created_by
      and new.headline is not distinct from old.headline
      and new.details is not distinct from old.details
      and new.link_url is not distinct from old.link_url
      and new.version is not distinct from old.version
    then
      raise exception 'Announcement author changes only with content or version.'
        using errcode = 'check_violation';
    end if;

    if new.version < old.version then
      raise exception 'Announcement version cannot decrease.'
        using errcode = 'check_violation';
    end if;

    if new.version > old.version + 1 then
      raise exception 'Announcement version must increment by 1.'
        using errcode = 'check_violation';
    end if;

    new.updated_at := now();
  elsif new.version <> 1 then
    raise exception 'New announcements must start at version 1.'
      using errcode = 'check_violation';
  end if;

  if tg_op = 'INSERT' and new.workspace_id is not null and new.ended_at is null then
    perform pg_advisory_xact_lock(
      hashtextextended('zentra.announcements:' || new.workspace_id::text, 0)
    );
    if (
      select count(*)
      from public.announcements a
      where a.workspace_id = new.workspace_id
        and a.ended_at is null
        and a.ends_at > now()
    ) >= 20 then
      raise exception 'This workspace already has 20 active or scheduled announcements.'
        using errcode = 'program_limit_exceeded';
    end if;
  end if;

  if new.level = 'important' and new.ended_at is null then
    perform pg_advisory_xact_lock(
      hashtextextended('zentra.announcements:' || coalesce(new.workspace_id::text, 'platform'), 0)
    );
    if exists (
      select 1
      from public.announcements a
      where a.id is distinct from new.id
        and a.level = 'important'
        and a.ended_at is null
        and a.workspace_id is not distinct from new.workspace_id
        and tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(new.starts_at, new.ends_at, '[)')
    ) then
      raise exception 'Another important announcement is already scheduled during this time.'
        using errcode = 'exclusion_violation';
    end if;
  end if;

  return new;
end;
$$;

-- Refuse creating a workspace for an account that is deleting.
create or replace function public.create_workspace(
  p_user_id uuid, p_email text, p_display_name text, p_name text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  first_workspace boolean;
  created public.workspaces%rowtype;
begin
  perform 1 from public.platform_setup where singleton for share;
  if not public.can_create_workspace(p_user_id) then
    return jsonb_build_object('result', 'closed');
  end if;
  if exists (select 1 from private.account_deletion_jobs where user_id = p_user_id) then
    return jsonb_build_object('result', 'deleting');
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

-- Prevent creating or accepting platform ownership transfers involving a deleting account.
create or replace function public.platform_owner_transfer(
  p_actor uuid, p_action text, p_transfer uuid default null, p_email text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  setup public.platform_setup%rowtype;
  offer public.platform_owner_transfers%rowtype;
  recipient auth.users%rowtype;
  result text;
begin
  select * into setup from public.platform_setup where singleton for update;
  if p_action in ('owner', 'create', 'cancel') and setup.owner_id is distinct from p_actor then
    return '{"result":"forbidden"}';
  end if;
  select * into offer from public.platform_owner_transfers where status = 'pending' for update;
  if offer.id is not null and offer.expires_at <= clock_timestamp() then
    update public.platform_owner_transfers set status = 'expired', decided_at = clock_timestamp()
    where id = offer.id;
    insert into public.platform_audit_log (actor_name, area, action, after)
    values ('System', 'owner', 'owner.expired', jsonb_build_object('transferId', offer.id));
    offer := null;
  end if;

  if p_action = 'owner' then
    return jsonb_build_object(
      'owner', jsonb_build_object('name', public.platform_account_name(setup.owner_id), 'since', setup.claimed_at),
      'pendingTransfer', case when offer.id is not null then jsonb_build_object(
        'id', offer.id, 'toEmail', offer.to_email, 'createdAt', offer.created_at, 'expiresAt', offer.expires_at
      ) end
    );
  elsif p_action = 'offer' then
    if offer.to_user = p_actor and offer.from_user = setup.owner_id
      and not exists (select 1 from private.account_deletion_jobs where user_id = p_actor)
    then
      return jsonb_build_object('id', offer.id, 'fromName', public.platform_account_name(offer.from_user),
                                'expiresAt', offer.expires_at);
    end if;
    return null;
  elsif p_action = 'create' then
    if offer.id is not null then return '{"result":"conflict"}'; end if;
    select users.* into recipient from auth.users as users
      where lower(users.email) = lower(p_email)
        and coalesce((to_jsonb(users)->>'is_sso_user')::boolean, false) is false
        and to_jsonb(users)->>'deleted_at' is null
        and not exists (select 1 from private.account_deletion_jobs where user_id = users.id)
      limit 1;
    if not found then return '{"result":"unknown_email"}'; end if;
    if recipient.id = p_actor then return '{"result":"own_email"}'; end if;
    insert into public.platform_owner_transfers (from_user, to_user, to_email)
    values (p_actor, recipient.id, recipient.email) returning * into offer;
    result := 'requested';
  elsif p_action in ('cancel', 'accept', 'decline') then
    select * into offer from public.platform_owner_transfers where id = p_transfer for update;
    if not found or (p_action = 'cancel' and offer.from_user <> p_actor)
      or (p_action <> 'cancel' and offer.to_user <> p_actor) then
      return '{"result":"missing"}';
    end if;
    if offer.status <> 'pending' or offer.from_user is distinct from setup.owner_id then
      if p_action <> 'cancel' and (offer.status = 'expired' or offer.from_user is distinct from setup.owner_id)
        and offer.status <> 'accepted' then return '{"result":"gone"}'; end if;
      return '{"result":"missing"}';
    end if;
    if p_action = 'accept' and exists (
      select 1 from private.account_deletion_jobs where user_id = p_actor
    ) then
      return '{"result":"gone"}';
    end if;
    result := case p_action when 'cancel' then 'cancelled' when 'accept' then 'accepted' else 'declined' end;
    update public.platform_owner_transfers set status = result, decided_at = clock_timestamp() where id = offer.id;
    if result = 'accepted' then
      update public.platform_setup set owner_id = p_actor, claimed_at = now(), updated_at = now() where singleton;
    end if;
  else
    raise exception 'Unknown transfer action';
  end if;
  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  values (p_actor, public.platform_account_name(p_actor), 'owner', 'owner.' || result,
          jsonb_build_object('transferId', offer.id));
  return jsonb_build_object('id', offer.id, 'toEmail', offer.to_email, 'expiresAt', offer.expires_at);
end;
$$;

-- 5) Account deletion RPCs (deterministic lock order matches existing ownership RPCs) ------------
-- Lock order:
--   1. public.platform_setup (FOR SHARE)
--   2. public.platform_owner_transfers (pending rows involving user, ORDER BY id FOR UPDATE)
--   3. public.workspaces (all workspaces user belongs to, ORDER BY id FOR UPDATE)
--   4. public.workspace_memberships (user's rows, ORDER BY workspace_id, id FOR UPDATE)
--   5. auth.users (user row, FOR UPDATE — blocks concurrent create_workspace FK KEY SHARE)
--   6. private.account_deletion_jobs / private.account_deletion_confirmations
--   7. auth.sessions (ORDER BY id FOR UPDATE)
--   8. public.api_keys (ORDER BY id FOR UPDATE)

create function public.get_account_deletion_preview(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from private.account_deletion_jobs where user_id = p_user) then
    return jsonb_build_object('result', 'deleting');
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    return jsonb_build_object('result', 'deleting');
  end if;
  return jsonb_build_object('result', 'ok') || private.account_deletion_preview_data(p_user);
end;
$$;

create function public.issue_account_deletion_confirmation(
  p_user uuid,
  p_revision bigint,
  p_token_digest text,
  p_ttl_seconds integer default 600
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_preview jsonb;
  v_ttl integer := least(greatest(coalesce(p_ttl_seconds, 600), 60), 900);
  v_expires timestamptz := clock_timestamp() + make_interval(secs => v_ttl);
begin
  if p_token_digest is null or p_token_digest !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid confirmation digest.' using errcode = 'invalid_parameter_value';
  end if;

  perform 1 from public.platform_setup where singleton for share;
  perform 1 from public.platform_owner_transfers
    where status = 'pending' and (from_user = p_user or to_user = p_user)
    order by id for update;
  perform 1 from public.workspaces
    where id in (select workspace_id from public.workspace_memberships where user_id = p_user)
    order by id for update;
  perform 1 from public.workspace_memberships
    where user_id = p_user
    order by workspace_id, id for update;
  perform 1 from auth.users where id = p_user for update;
  if not found then
    return jsonb_build_object('result', 'deletion_in_progress');
  end if;

  if exists (select 1 from private.account_deletion_jobs where user_id = p_user) then
    return jsonb_build_object('result', 'deletion_in_progress');
  end if;

  v_preview := private.account_deletion_preview_data(p_user);

  if (v_preview->>'hasVerifiedMfa')::boolean then
    return jsonb_build_object('result', 'proof_required');
  end if;

  if (v_preview->>'revision')::bigint is distinct from p_revision then
    return jsonb_build_object(
      'result', 'revision_conflict',
      'revision', (v_preview->>'revision')::bigint,
      'blockers', v_preview->'blockers'
    );
  end if;

  if not (v_preview->>'canDelete')::boolean then
    return jsonb_build_object(
      'result', 'owner_transfer_required',
      'revision', (v_preview->>'revision')::bigint,
      'blockers', v_preview->'blockers'
    );
  end if;

  insert into private.account_deletion_confirmations (user_id, token_digest, revision, created_at, expires_at, consumed_at)
  values (p_user, p_token_digest, p_revision, clock_timestamp(), v_expires, null)
  on conflict (user_id) do update set
    token_digest = excluded.token_digest,
    revision = excluded.revision,
    created_at = excluded.created_at,
    expires_at = excluded.expires_at,
    consumed_at = null;

  return jsonb_build_object('result', 'issued', 'expiresAt', v_expires);
end;
$$;

create function public.accept_account_deletion(
  p_user uuid,
  p_confirmation_digest text,
  p_revision bigint,
  p_idempotency_key text,
  p_status_token_digest text,
  p_receipt_ttl_seconds integer default 86400
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_ttl integer := least(greatest(coalesce(p_receipt_ttl_seconds, 86400), 300), 604800);
  v_receipt_expires timestamptz := v_now + make_interval(secs => v_ttl);
  v_email text;
  v_confirm private.account_deletion_confirmations%rowtype;
  v_preview jsonb;
  v_revoked_sessions integer := 0;
  v_revoked_keys integer := 0;
  v_removed_memberships integer := 0;
  v_job_id uuid;
  v_ws_row record;
  v_deleted_label constant text := 'Deleted account';
begin
  if p_confirmation_digest is null or p_confirmation_digest !~ '^[0-9a-f]{64}$'
    or p_status_token_digest is null or p_status_token_digest !~ '^[0-9a-f]{64}$'
    or p_idempotency_key is null or char_length(btrim(p_idempotency_key)) = 0
  then
    return jsonb_build_object('result', 'proof_required');
  end if;

  -- Deterministic lock order matching transfer_workspace_ownership and platform_owner_transfer.
  perform 1 from public.platform_setup where singleton for share;
  perform 1 from public.platform_owner_transfers
    where status = 'pending' and (from_user = p_user or to_user = p_user)
    order by id for update;
  perform 1 from public.workspaces
    where id in (select workspace_id from public.workspace_memberships where user_id = p_user)
    order by id for update;
  perform 1 from public.workspace_memberships
    where user_id = p_user
    order by workspace_id, id for update;
  select lower(btrim(email)) into v_email from auth.users where id = p_user for update;
  if not found then
    return jsonb_build_object('result', 'deletion_in_progress');
  end if;

  if exists (select 1 from private.account_deletion_jobs where user_id = p_user) then
    return jsonb_build_object('result', 'deletion_in_progress');
  end if;

  select * into v_confirm
  from private.account_deletion_confirmations
  where user_id = p_user
    and token_digest = p_confirmation_digest
    and consumed_at is null
    and expires_at > v_now
  for update;

  if not found then
    return jsonb_build_object('result', 'proof_required');
  end if;

  -- Re-check ownership and MFA across ALL memberships (catches changes while waiting on locks).
  v_preview := private.account_deletion_preview_data(p_user);

  if (v_preview->>'hasVerifiedMfa')::boolean then
    return jsonb_build_object('result', 'proof_required');
  end if;

  if not (v_preview->>'canDelete')::boolean then
    return jsonb_build_object(
      'result', 'owner_transfer_required',
      'revision', (v_preview->>'revision')::bigint,
      'blockers', v_preview->'blockers'
    );
  end if;

  if v_confirm.revision is distinct from p_revision
    or (v_preview->>'revision')::bigint is distinct from p_revision
  then
    return jsonb_build_object(
      'result', 'revision_conflict',
      'revision', (v_preview->>'revision')::bigint,
      'blockers', v_preview->'blockers'
    );
  end if;

  -- Claim confirmation and record durable deletion job (no PII stored).
  update private.account_deletion_confirmations
  set consumed_at = v_now
  where user_id = p_user;

  insert into private.account_deletion_jobs (
    user_id, state, idempotency_key, status_token_digest, receipt_expires_at, next_attempt_at
  )
  values (
    p_user, 'deleting', left(btrim(p_idempotency_key), 128), p_status_token_digest, v_receipt_expires, v_now
  );

  -- Revoke all sessions and device metadata.
  perform 1 from auth.sessions where user_id = p_user order by id for update;
  delete from private.device_sessions where user_id = p_user;
  delete from auth.sessions where user_id = p_user;
  get diagnostics v_revoked_sessions = row_count;

  -- Revoke all active API keys created by this account (including in deleted/purging workspaces),
  -- notify remaining owners without exposing key material, and clear creator attribution on all keys.
  perform 1 from public.api_keys where created_by = p_user order by id for update;

  for v_ws_row in
    select k.workspace_id, count(*)::integer as revoked_count, m.user_id as owner_id
    from public.api_keys as k
    join public.workspace_memberships as m
      on m.workspace_id = k.workspace_id
      and m.role = 'owner'
      and m.status = 'active'
    where k.created_by = p_user
      and k.revoked_at is null
      and k.expires_at > v_now
      and m.user_id is not null
      and m.user_id <> p_user
    group by k.workspace_id, m.user_id
  loop
    insert into public.notifications (
      user_id, workspace_id, category, type, title, body, link, data, dedupe_key
    )
    values (
      v_ws_row.owner_id,
      v_ws_row.workspace_id,
      'workspace',
      'workspace.api_key_revoked_account_deleted',
      'API keys revoked',
      format(
        '%s API %s created by a deleted account %s revoked.',
        v_ws_row.revoked_count,
        case when v_ws_row.revoked_count = 1 then 'key' else 'keys' end,
        case when v_ws_row.revoked_count = 1 then 'was' else 'were' end
      ),
      format('/%s/settings', v_ws_row.workspace_id),
      jsonb_build_object('revokedCount', v_ws_row.revoked_count),
      format('account-deleted-keys:%s:%s', v_ws_row.workspace_id, p_user)
    )
    on conflict (user_id, dedupe_key) do nothing;
  end loop;

  update public.api_keys
  set revoked_at = v_now,
      created_by = null
  where created_by = p_user
    and revoked_at is null;
  get diagnostics v_revoked_keys = row_count;

  update public.api_keys
  set created_by = null
  where created_by = p_user;

  -- Cancel pending confirmation, reset, and invite emails tied to this account/address/creator.
  for v_job_id in
    select id from public.email_outbox
    where state in ('queued', 'sending')
      and (
        requested_by = p_user
        or id in (select job_id from zentra_proofs.accounts where user_id = p_user and job_id is not null)
        or id in (
          select job_id from public.workspace_email_invites
          where consumed_at is null
            and cancelled_at is null
            and job_id is not null
            and (
              creator = p_user
              or (v_email is not null and lower(btrim(email)) = v_email)
            )
        )
      )
    for update
  loop
    perform public.close_email(v_job_id, 'cancelled', 'configuration_changed');
  end loop;

  delete from zentra_proofs.accounts where user_id = p_user;
  delete from zentra_proofs.resets where user_id = p_user;
  delete from zentra_proofs.passwords where user_id = p_user;
  delete from zentra_admission.reservations
    where user_id = p_user or (v_email is not null and lower(btrim(email)) = v_email);
  if v_email is not null then
    delete from zentra_joins.email_proofs where lower(btrim(email)) = v_email;
  end if;

  -- Revoke live join codes issued by this account and clear creator links.
  update public.workspace_join_codes
  set revoked_at = v_now,
      created_by = null
  where created_by = p_user
    and revoked_at is null;
  update public.workspace_join_codes
  set created_by = null
  where created_by = p_user;

  -- Disconnect personal GitHub OAuth credentials and transient setup states.
  delete from public.github_user_links where user_id = p_user;
  delete from public.github_app_setup_states where user_id = p_user;

  -- Cancel pending platform ownership transfers involving this account.
  update public.platform_owner_transfers
  set status = 'cancelled',
      decided_at = v_now
  where status = 'pending'
    and (from_user = p_user or to_user = p_user);

  -- Delete personal activity, notifications, preferences, receipts, and email test requests.
  delete from public.policy_activity where owner_id = p_user;
  delete from public.notifications where user_id = p_user;
  delete from public.user_notification_preferences where user_id = p_user;
  delete from public.announcement_receipts where user_id = p_user;
  delete from public.policy_read_confirmations where user_id = p_user;
  delete from public.email_service_tests where requested_by = p_user;

  -- Scrub mutable attribution while keeping policies, versions, reviews, training, and history.
  perform set_config('policydesk.account_deletion_scrub', p_user::text, true);

  update public.policies
    set owner_id = null, created_by = v_deleted_label
    where owner_id = p_user;
  update public.policies set submitted_by = null where submitted_by = p_user;
  update public.policy_labels
    set owner_id = null, created_by = v_deleted_label
    where owner_id = p_user;
  update public.policy_approval_events
    set actor_id = null, actor_name = v_deleted_label
    where actor_id = p_user;
  update public.policy_versions
    set created_by = null, created_by_name = v_deleted_label
    where created_by = p_user;
  update public.policy_read_reminders set last_reminded_by = null where last_reminded_by = p_user;

  update public.scan_reviews set assignee_id = null where assignee_id = p_user;
  update public.scan_reviews set decided_by = null where decided_by = p_user;
  update public.scan_review_events
    set actor_id = case when actor_id = p_user then null else actor_id end,
        details = details
          || case when details->>'previous_assignee_id' = p_user::text
                  then jsonb_build_object('previous_assignee_id', null) else '{}'::jsonb end
          || case when details->>'assignee_id' = p_user::text
                  then jsonb_build_object('assignee_id', null) else '{}'::jsonb end
    where actor_id = p_user
       or details->>'previous_assignee_id' = p_user::text
       or details->>'assignee_id' = p_user::text;
  update public.scan_review_settings set updated_by = null where updated_by = p_user;

  update public.training_settings set updated_by = null where updated_by = p_user;
  update public.training_retention_changes set actor_id = null where actor_id = p_user;
  update public.training_samples set reviewer_id = null where reviewer_id = p_user;
  update public.training_samples set excluded_by = null where excluded_by = p_user;
  update public.training_sample_events set actor_id = null where actor_id = p_user;
  update public.training_downloads
    set actor_id = null, actor_name = v_deleted_label
    where actor_id = p_user;

  update public.repository_connections set connected_by = null where connected_by = p_user;
  update public.repository_history_deletions
    set deleted_by = null, deleted_by_name = v_deleted_label
    where deleted_by = p_user;
  update public.repository_scanner_trust_events
    set changed_by = null, changed_by_name = v_deleted_label
    where changed_by = p_user;
  update public.scanner_setup_requests
    set opened_by = null, opened_by_name = v_deleted_label
    where opened_by = p_user;
  update public.github_app_credentials set connected_by = null where connected_by = p_user;

  update public.notifications set actor_id = null where actor_id = p_user;
  update public.notification_events set actor_id = null where actor_id = p_user;
  update public.workspace_notification_rules set updated_by = null where updated_by = p_user;
  update public.announcements
    set created_by = null, created_by_name = v_deleted_label
    where created_by = p_user;
  update public.announcements set updated_by = null where updated_by = p_user;
  update public.notification_channels set created_by = null where created_by = p_user;
  update public.notification_channels set updated_by = null where updated_by = p_user;
  update public.email_settings set updated_by = null where updated_by = p_user;
  update public.platform_settings set updated_by = null where updated_by = p_user;
  update public.feature_flags set updated_by = null where updated_by = p_user;
  update public.platform_maintenance set started_by = null where started_by = p_user;
  update public.workspaces set created_by = null where created_by = p_user;
  update public.workspaces set deleted_by = null where deleted_by = p_user;

  -- Remove all memberships (non-owner guaranteed above). Triggers keep workspace audit log locked
  -- and zentra_invites.end_membership() cancels pending invites created by or addressed to p_user.
  delete from public.workspace_memberships where user_id = p_user;
  get diagnostics v_removed_memberships = row_count;

  -- Cancel any remaining pending invites tied to this user (e.g. if membership was already gone),
  -- then clear creator/redeemer attribution.
  update public.workspace_email_invites
  set cancelled_at = v_now
  where consumed_at is null
    and cancelled_at is null
    and (
      creator = p_user
      or (v_email is not null and lower(btrim(email)) = v_email)
    );
  update public.workspace_email_invites set creator = null where creator = p_user;
  update public.workspace_email_invites set redeemer = null where redeemer = p_user;

  -- Immediately scrub Auth PII and block sign-in/refresh until the worker hard-deletes Auth user.
  update auth.users
  set email = 'deleted-' || p_user::text || '@deleted.invalid',
      raw_user_meta_data = '{}'::jsonb,
      banned_until = '2999-12-31T23:59:59Z'::timestamptz,
      updated_at = v_now
  where id = p_user;

  -- After updating auth.users so sync_profile_display_name cannot overwrite the scrubbed label.
  update public.profiles
  set display_name = v_deleted_label,
      avatar_url = null,
      updated_at = v_now
  where id = p_user;

  update private.account_deletion_jobs
  set revoked_key_count = v_revoked_keys,
      removed_membership_count = v_removed_memberships,
      revoked_session_count = v_revoked_sessions
  where user_id = p_user;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  values (
    p_user,
    v_deleted_label,
    'accounts',
    'account.deletion_requested',
    jsonb_build_object(
      'jobId', p_user,
      'revokedKeyCount', v_revoked_keys,
      'removedMemberships', v_removed_memberships,
      'revokedSessions', v_revoked_sessions
    )
  );

  return jsonb_build_object(
    'result', 'accepted',
    'state', 'deleting',
    'expiresAt', v_receipt_expires
  );
end;
$$;

create function public.claim_account_deletion_job(
  p_user uuid,
  p_lease_seconds integer default 300
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_lease interval := make_interval(secs => least(greatest(coalesce(p_lease_seconds, 300), 30), 1800));
  v_token uuid := gen_random_uuid();
  v_job private.account_deletion_jobs%rowtype;
begin
  update private.account_deletion_jobs
  set attempts = attempts + 1,
      lease_token = v_token,
      lease_expires_at = v_now + v_lease
  where user_id = p_user
    and state <> 'deleted'
    and (lease_expires_at is null or lease_expires_at <= v_now)
  returning * into v_job;

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'user_id', v_job.user_id,
    'state', v_job.state,
    'attempts', v_job.attempts,
    'lease_token', v_job.lease_token,
    'storage_cleaned_at', v_job.storage_cleaned_at,
    'auth_deleted_at', v_job.auth_deleted_at
  );
end;
$$;

create function public.claim_due_account_deletions(
  p_limit integer default 25,
  p_lease_seconds integer default 300
)
returns table (
  user_id uuid,
  state text,
  attempts integer,
  lease_token uuid,
  storage_cleaned_at timestamptz,
  auth_deleted_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_cap integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_lease interval := make_interval(secs => least(greatest(coalesce(p_lease_seconds, 300), 30), 1800));
  v_job record;
  v_token uuid;
begin
  -- Purge completed cleanup metadata once its short-lived receipt window has expired.
  delete from private.account_deletion_jobs as j
  where j.state = 'deleted'
    and j.receipt_expires_at <= v_now;

  for v_job in
    select j.user_id
    from private.account_deletion_jobs as j
    where j.state <> 'deleted'
      and j.next_attempt_at <= v_now
      and (j.lease_expires_at is null or j.lease_expires_at <= v_now)
    order by j.next_attempt_at asc, j.created_at asc
    limit v_cap
    for update skip locked
  loop
    v_token := gen_random_uuid();
    return query
    update private.account_deletion_jobs as j
    set attempts = j.attempts + 1,
        lease_token = v_token,
        lease_expires_at = v_now + v_lease
    where j.user_id = v_job.user_id
    returning j.user_id, j.state, j.attempts, j.lease_token, j.storage_cleaned_at, j.auth_deleted_at;
  end loop;
end;
$$;

create function public.mark_account_deletion_progress(
  p_user uuid,
  p_lease_token uuid,
  p_step text,
  p_error_type text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_job private.account_deletion_jobs%rowtype;
  v_backoff interval;
begin
  select * into v_job
  from private.account_deletion_jobs
  where user_id = p_user
    and lease_token = p_lease_token
    and state <> 'deleted'
  for update;

  if not found then
    return jsonb_build_object('result', 'lease_lost');
  end if;

  if p_step = 'storage_cleaned' then
    update private.account_deletion_jobs
    set state = 'storage_cleaned',
        storage_cleaned_at = coalesce(storage_cleaned_at, v_now)
    where user_id = p_user;
    return jsonb_build_object('result', 'storage_cleaned');
  end if;

  if p_step = 'completed' then
    if exists (select 1 from auth.users where id = p_user) then
      return jsonb_build_object('result', 'auth_user_still_exists');
    end if;

    update private.account_deletion_jobs
    set state = 'deleted',
        auth_deleted_at = coalesce(auth_deleted_at, v_now),
        completed_at = v_now,
        lease_token = null,
        lease_expires_at = null,
        last_error_type = null
    where user_id = p_user;

    insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
    values (
      null,
      'Deleted account',
      'accounts',
      'account.deleted',
      jsonb_build_object(
        'jobId', p_user,
        'revokedKeyCount', v_job.revoked_key_count,
        'removedMemberships', v_job.removed_membership_count,
        'revokedSessions', v_job.revoked_session_count,
        'attempts', v_job.attempts
      )
    );

    return jsonb_build_object('result', 'deleted');
  end if;

  if p_step = 'retry' then
    v_backoff := make_interval(secs => least(300 * (2 ^ least(v_job.attempts, 6))::integer, 86400));
    update private.account_deletion_jobs
    set lease_token = null,
        lease_expires_at = null,
        last_error_type = left(coalesce(p_error_type, 'CleanupError'), 80),
        next_attempt_at = v_now + v_backoff
    where user_id = p_user;
    return jsonb_build_object('result', 'retry_scheduled');
  end if;

  raise exception 'Unknown account deletion progress step.'
    using errcode = 'invalid_parameter_value';
end;
$$;

create function public.get_account_deletion_status(p_status_token_digest text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select jsonb_build_object(
        'result', 'ok',
        'state',
        case
          when j.state = 'deleted' then 'deleted'
          when j.attempts >= 3 or j.created_at < clock_timestamp() - interval '15 minutes'
            then 'delayed'
          else 'deleting'
        end
      )
      from private.account_deletion_jobs as j
      where j.status_token_digest = p_status_token_digest
        and j.receipt_expires_at > clock_timestamp()
    ),
    jsonb_build_object('result', 'not_found')
  );
$$;

revoke all on function
  public.get_account_deletion_preview(uuid),
  public.issue_account_deletion_confirmation(uuid, bigint, text, integer),
  public.accept_account_deletion(uuid, text, bigint, text, text, integer),
  public.claim_account_deletion_job(uuid, integer),
  public.claim_due_account_deletions(integer, integer),
  public.mark_account_deletion_progress(uuid, uuid, text, text),
  public.get_account_deletion_status(text)
from public, anon, authenticated;

grant execute on function
  public.get_account_deletion_preview(uuid),
  public.issue_account_deletion_confirmation(uuid, bigint, text, integer),
  public.accept_account_deletion(uuid, text, bigint, text, text, integer),
  public.claim_account_deletion_job(uuid, integer),
  public.claim_due_account_deletions(integer, integer),
  public.mark_account_deletion_progress(uuid, uuid, text, text),
  public.get_account_deletion_status(text)
to service_role;
