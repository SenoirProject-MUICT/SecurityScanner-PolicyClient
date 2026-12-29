-- KAN-163 (KAN-63 Section 1): Two-step sign-in (TOTP authenticator app),
-- hashed one-time backup codes, policy flags, and 24-hour assisted recovery.
--
-- Security invariants:
--   * All secrets, backup-code hashes, pending sign-in token blobs, confirmations,
--     rate-limit buckets, and recovery requests live in the private schema with RLS
--     enabled and no privileges for public, anon, authenticated, or service_role.
--   * Access is exclusively through narrow security definer RPCs granted to
--     service_role only. Secrets and plaintext codes are never returned after setup
--     and never written to audit logs.
--   * 24-hour assisted recovery wait is enforced at the database layer (table CHECK
--     constraint, server-computed completes_at, and SQL clock check at claim and
--     completion). Neither API callers nor platform owners can bypass it.
--   * Preserves deploy/ci/rights.sql parity: no new tables or grants in public for
--     anon/authenticated; only workspaces.require_mfa boolean default false and
--     service_role-only RPCs are added.

create schema if not exists private;

-- ---------------------------------------------------------------------------
-- 1. Workspace policy column & email outbox purpose
-- ---------------------------------------------------------------------------

alter table public.workspaces
  add column require_mfa boolean not null default false;

alter table public.email_outbox drop constraint email_outbox_purpose_check;
alter table public.email_outbox add constraint email_outbox_purpose_check
  check (purpose in ('test', 'invite', 'password_reset', 'email_confirmation', 'registration', 'mfa_recovery'));

-- ---------------------------------------------------------------------------
-- 2. Private tables (secrets, backup codes, pending logins, confirmations, limits, recovery)
-- ---------------------------------------------------------------------------

create table private.user_totp (
  user_id uuid primary key references auth.users(id) on delete cascade,
  secret_ciphertext text,
  pending_secret_ciphertext text,
  pending_enrollment_id uuid,
  pending_expires_at timestamptz,
  enabled_at timestamptz,
  must_re_enroll boolean not null default false,
  last_used_step bigint,
  verified_at timestamptz,
  backup_codes_generated_at timestamptz,
  revision integer not null default 1 check (revision >= 1),
  updated_at timestamptz not null default now(),
  constraint user_totp_enabled_has_secret check (enabled_at is null or secret_ciphertext is not null),
  constraint user_totp_pending_pair check (
    (pending_enrollment_id is null and pending_secret_ciphertext is null and pending_expires_at is null)
    or (pending_enrollment_id is not null and pending_secret_ciphertext is not null and pending_expires_at is not null)
  )
);

create table private.user_backup_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  code_hash text not null,
  batch_id uuid not null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);

create index user_backup_codes_unused_idx
  on private.user_backup_codes (user_id)
  where used_at is null;

create table private.mfa_pending_sign_ins (
  id uuid primary key default gen_random_uuid(),
  token_digest text not null unique check (token_digest ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  purpose text not null check (purpose in ('mfa_verify', 'mfa_re_enroll')),
  tokens_ciphertext text not null,
  failed_attempts integer not null default 0 check (failed_attempts between 0 and 100),
  max_attempts integer not null default 5 check (max_attempts between 1 and 20),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now()
);

create index mfa_pending_sign_ins_user_idx on private.mfa_pending_sign_ins (user_id);
create index mfa_pending_sign_ins_expires_idx on private.mfa_pending_sign_ins (expires_at);

create table private.mfa_confirmations (
  id uuid primary key default gen_random_uuid(),
  token_digest text not null unique check (token_digest ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid,
  action text not null check (
    action in (
      'enroll',
      'replace',
      'backup_codes',
      'disable',
      'workspace_policy',
      'platform_policy',
      'recovery_lookup',
      'recovery_schedule'
    )
  ),
  target_user_id uuid,
  target_revision integer,
  used_at timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index mfa_confirmations_user_idx on private.mfa_confirmations (user_id);
create index mfa_confirmations_expires_idx on private.mfa_confirmations (expires_at);

create table private.mfa_rate_limits (
  bucket_key text primary key check (char_length(bucket_key) between 1 and 256),
  attempts integer not null default 0 check (attempts >= 0),
  window_started_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null
);

create index mfa_rate_limits_expires_idx on private.mfa_rate_limits (expires_at);

create table private.mfa_recovery_requests (
  id uuid primary key default gen_random_uuid(),
  target_user_id uuid not null references auth.users(id) on delete cascade,
  requested_by uuid references auth.users(id) on delete set null,
  reference_code text not null unique check (char_length(reference_code) between 4 and 40),
  state text not null default 'scheduled'
    check (state in ('scheduled', 'cancelled', 'applying', 'completed')),
  verification_method text not null
    check (verification_method in ('in_person', 'directory_phone', 'manager_hr', 'secondary_channel')),
  reason text not null check (char_length(reason) between 3 and 500),
  requested_at timestamptz not null default clock_timestamp(),
  completes_at timestamptz not null,
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id) on delete set null,
  cancel_reason text check (cancel_reason is null or char_length(cancel_reason) <= 500),
  cancel_token_digest text unique check (cancel_token_digest is null or cancel_token_digest ~ '^[0-9a-f]{64}$'),
  completed_at timestamptz,
  lease_token uuid,
  lease_expires_at timestamptz,
  revision integer not null default 1 check (revision >= 1),
  notice_status jsonb not null default '{}'::jsonb,
  constraint mfa_recovery_24h_wait check (completes_at >= requested_at + interval '24 hours'),
  constraint mfa_recovery_cancelled_consistency check (
    (state = 'cancelled' and cancelled_at is not null)
    or (state <> 'cancelled' and cancelled_at is null)
  ),
  constraint mfa_recovery_completed_consistency check (
    (state = 'completed' and completed_at is not null)
    or (state <> 'completed' and completed_at is null)
  )
);

create unique index mfa_recovery_one_active_per_target
  on private.mfa_recovery_requests (target_user_id)
  where state in ('scheduled', 'applying');

create index mfa_recovery_due_idx
  on private.mfa_recovery_requests (completes_at)
  where state = 'scheduled';

-- Lock down all private tables completely.
alter table private.user_totp enable row level security;
alter table private.user_backup_codes enable row level security;
alter table private.mfa_pending_sign_ins enable row level security;
alter table private.mfa_confirmations enable row level security;
alter table private.mfa_rate_limits enable row level security;
alter table private.mfa_recovery_requests enable row level security;

revoke all on
  private.user_totp,
  private.user_backup_codes,
  private.mfa_pending_sign_ins,
  private.mfa_confirmations,
  private.mfa_rate_limits,
  private.mfa_recovery_requests
from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Internal helpers & lifecycle triggers
-- ---------------------------------------------------------------------------

create function private.mfa_two_step_setup_allowed()
returns boolean language sql stable set search_path = '' as $$
  select coalesce(
    (select enabled from public.feature_flags where key = 'twoStepSignIn'),
    true
  );
$$;

create function private.mfa_platform_requires_admins()
returns boolean language sql stable set search_path = '' as $$
  select coalesce(
    (select enabled from public.feature_flags where key = 'requireTwoStepForAdmins'),
    false
  );
$$;

create function private.mfa_user_required_by_platform(p_user uuid)
returns boolean language sql stable set search_path = '' as $$
  select private.mfa_platform_requires_admins()
    and (
      exists (select 1 from public.platform_setup where singleton and owner_id = p_user)
      or exists (
        select 1
        from public.workspace_memberships m
        join public.workspaces w on w.id = m.workspace_id
        where m.user_id = p_user
          and m.status = 'active'
          and m.role in ('owner', 'security_admin')
          and w.lifecycle_state in ('active', 'deleted')
      )
    );
$$;

create function private.mfa_workspace_requirements_count()
returns integer language sql stable set search_path = '' as $$
  select count(*)::integer
  from public.workspaces
  where require_mfa = true
    and lifecycle_state in ('active', 'deleted');
$$;

create function private.mfa_owner_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update private.mfa_recovery_requests
  set state = 'cancelled',
      cancelled_at = clock_timestamp(),
      cancel_reason = 'Platform owner changed before scheduled reset.',
      cancel_token_digest = null,
      revision = revision + 1
  where state = 'scheduled'
    and requested_by = old.owner_id;
  return new;
end;
$$;

create trigger cancel_mfa_recovery_on_owner_change
  after update of owner_id on public.platform_setup
  for each row when (old.owner_id is distinct from new.owner_id)
  execute function private.mfa_owner_changed();

create function private.mfa_account_soft_deleted()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update private.mfa_recovery_requests
  set state = 'cancelled',
      cancelled_at = clock_timestamp(),
      cancel_reason = 'Account deleted.',
      cancel_token_digest = null,
      revision = revision + 1
  where target_user_id = old.id
    and state in ('scheduled', 'applying');
  delete from private.mfa_pending_sign_ins where user_id = old.id;
  delete from private.mfa_confirmations where user_id = old.id or target_user_id = old.id;
  return new;
end;
$$;

create trigger cancel_mfa_on_soft_delete
  after update of deleted_at on auth.users
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function private.mfa_account_soft_deleted();

revoke all on function
  private.mfa_two_step_setup_allowed(),
  private.mfa_platform_requires_admins(),
  private.mfa_user_required_by_platform(uuid),
  private.mfa_workspace_requirements_count(),
  private.mfa_owner_changed(),
  private.mfa_account_soft_deleted()
from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Update existing session check & feature flag lock
-- ---------------------------------------------------------------------------

-- Keep KAN-159 account_deletion_jobs check and also block normal sessions while
-- mandatory re-enrollment is pending after an assisted recovery reset.
create or replace function public.check_device_session(
  p_user uuid, p_current uuid, p_label text, p_touch boolean
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  last_seen timestamptz;
begin
  if exists (select 1 from private.account_deletion_jobs where user_id = p_user) then
    return false;
  end if;

  if exists (
    select 1 from private.user_totp
    where user_id = p_user and must_re_enroll = true
  ) then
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

-- Refuse closing new two-step sign-in setup while any active or restorable workspace
-- requires MFA. Uses the same platform_setup lock as mfa_set_workspace_requirement.
create or replace function public.set_platform_feature_flag(
  p_actor uuid, p_name text, p_key text, p_enabled boolean, p_default boolean, p_note text default null
) returns jsonb language plpgsql set search_path = '' as $$
declare
  previous_enabled boolean;
  changed public.feature_flags%rowtype;
  v_req_count integer;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return '{"result":"forbidden"}'; end if;

  if p_key = 'twoStepSignIn' and p_enabled = false then
    select count(*)::integer into v_req_count
    from public.workspaces
    where require_mfa = true
      and lifecycle_state in ('active', 'deleted');
    if v_req_count > 0 then
      return jsonb_build_object(
        'result', 'workspace_requirements_active',
        'count', v_req_count
      );
    end if;
  end if;

  select enabled into previous_enabled from public.feature_flags where key = p_key for update;
  if not found then
    previous_enabled := p_default;
  end if;

  insert into public.feature_flags (key, enabled, updated_by, updated_at)
  values (p_key, p_enabled, p_actor, now())
  on conflict (key) do update
    set enabled = excluded.enabled,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
  returning * into changed;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, before, after, note)
  values (
    p_actor,
    left(p_name, 120),
    'flags',
    case when p_enabled then 'flag.enabled' else 'flag.disabled' end,
    jsonb_build_object('key', p_key, 'enabled', previous_enabled),
    jsonb_build_object('key', p_key, 'enabled', changed.enabled),
    p_note
  );

  return jsonb_build_object(
    'key', changed.key,
    'enabled', changed.enabled,
    'updatedAt', changed.updated_at
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Service-role RPCs: status, enrollment, verification, backup codes, disable
-- ---------------------------------------------------------------------------

create function public.mfa_get_status(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_row private.user_totp%rowtype;
  v_backup_count integer;
  v_required_ws uuid[];
  v_required_platform boolean;
  v_recovery jsonb;
begin
  select * into v_row from private.user_totp where user_id = p_user;

  select count(*)::integer into v_backup_count
  from private.user_backup_codes
  where user_id = p_user and used_at is null;

  select coalesce(array_agg(w.id order by w.id), '{}'::uuid[]) into v_required_ws
  from public.workspace_memberships m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = p_user
    and m.status = 'active'
    and w.lifecycle_state in ('active', 'deleted')
    and w.require_mfa = true;

  v_required_platform := private.mfa_user_required_by_platform(p_user);

  select jsonb_build_object(
    'id', r.id,
    'referenceCode', r.reference_code,
    'state', r.state,
    'requestedAt', r.requested_at,
    'completesAt', r.completes_at,
    'revision', r.revision
  ) into v_recovery
  from private.mfa_recovery_requests r
  where r.target_user_id = p_user
    and r.state in ('scheduled', 'applying')
  limit 1;

  return jsonb_build_object(
    'enrolled', (v_row.enabled_at is not null),
    'hasPending', (v_row.pending_enrollment_id is not null and v_row.pending_expires_at > now()),
    'mustReEnroll', coalesce(v_row.must_re_enroll, false),
    'backupCodesRemaining', coalesce(v_backup_count, 0),
    'setupAllowed', private.mfa_two_step_setup_allowed(),
    'requiredByPlatform', v_required_platform,
    'requiredByWorkspace', (array_length(v_required_ws, 1) > 0),
    'blockedWorkspaceIds', case
      when v_row.enabled_at is not null then '[]'::jsonb
      else to_jsonb(v_required_ws)
    end,
    'enabledAt', v_row.enabled_at,
    'verifiedAt', v_row.verified_at,
    'backupCodesGeneratedAt', v_row.backup_codes_generated_at,
    'revision', coalesce(v_row.revision, 1),
    'pendingRecovery', v_recovery
  );
end;
$$;

create function public.mfa_start_enrollment(
  p_user uuid,
  p_secret_ciphertext text,
  p_enrollment_id uuid,
  p_expires_at timestamptz,
  p_expected_revision integer default null,
  p_expected_enrolled boolean default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_existing private.user_totp%rowtype;
  v_updated uuid;
begin
  if not exists (
    select 1 from auth.users u where u.id = p_user and to_jsonb(u)->>'deleted_at' is null
  ) then
    return jsonb_build_object('result', 'account_unavailable');
  end if;

  select * into v_existing from private.user_totp where user_id = p_user for update;
  if found then
    if p_expected_enrolled is not null
      and (v_existing.enabled_at is not null) is distinct from p_expected_enrolled then
      return jsonb_build_object('result', 'revision_conflict');
    end if;
    if p_expected_revision is not null and v_existing.revision is distinct from p_expected_revision then
      return jsonb_build_object('result', 'revision_conflict');
    end if;
  elsif p_expected_enrolled is true then
    return jsonb_build_object('result', 'revision_conflict');
  end if;

  insert into private.user_totp (
    user_id,
    pending_secret_ciphertext,
    pending_enrollment_id,
    pending_expires_at,
    updated_at
  ) values (
    p_user,
    p_secret_ciphertext,
    p_enrollment_id,
    p_expires_at,
    now()
  )
  on conflict (user_id) do update
    set pending_secret_ciphertext = excluded.pending_secret_ciphertext,
        pending_enrollment_id = excluded.pending_enrollment_id,
        pending_expires_at = excluded.pending_expires_at,
        updated_at = now()
    where (p_expected_enrolled is null or (private.user_totp.enabled_at is not null) = p_expected_enrolled)
      and (p_expected_revision is null or private.user_totp.revision = p_expected_revision)
  returning user_id into v_updated;

  if not found then
    return jsonb_build_object('result', 'revision_conflict');
  end if;

  return jsonb_build_object(
    'result', 'ok',
    'enrollmentId', p_enrollment_id,
    'expiresAt', p_expires_at
  );
end;
$$;

create function public.mfa_get_pending_enrollment(
  p_user uuid,
  p_enrollment_id uuid
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_row private.user_totp%rowtype;
begin
  select * into v_row from private.user_totp where user_id = p_user;
  if not found or v_row.pending_enrollment_id is distinct from p_enrollment_id then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_row.pending_expires_at <= now() then
    return jsonb_build_object('result', 'expired');
  end if;

  return jsonb_build_object(
    'result', 'ok',
    'pendingSecretCiphertext', v_row.pending_secret_ciphertext,
    'expiresAt', v_row.pending_expires_at,
    'lastUsedStep', v_row.last_used_step,
    'alreadyEnrolled', (v_row.enabled_at is not null),
    'mustReEnroll', v_row.must_re_enroll,
    'revision', v_row.revision
  );
end;
$$;

create function public.mfa_check_access(
  p_user uuid,
  p_workspace_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_enrolled boolean;
  v_must_re_enroll boolean;
  v_ws_required boolean := false;
  v_platform_required boolean;
begin
  select (enabled_at is not null), coalesce(must_re_enroll, false)
  into v_enrolled, v_must_re_enroll
  from private.user_totp
  where user_id = p_user;

  v_enrolled := coalesce(v_enrolled, false);
  v_must_re_enroll := coalesce(v_must_re_enroll, false);

  if v_must_re_enroll then
    return jsonb_build_object('allowed', false, 'reason', 'mfa_enrollment_required');
  end if;

  if v_enrolled then
    return jsonb_build_object('allowed', true, 'reason', null);
  end if;

  v_platform_required := private.mfa_user_required_by_platform(p_user);
  if v_platform_required then
    return jsonb_build_object('allowed', false, 'reason', 'mfa_enrollment_required');
  end if;

  if p_workspace_id is not null then
    select coalesce(w.require_mfa, false) into v_ws_required
    from public.workspaces w
    where w.id = p_workspace_id
      and w.lifecycle_state in ('active', 'deleted');
    if v_ws_required then
      return jsonb_build_object('allowed', false, 'reason', 'mfa_enrollment_required');
    end if;
  end if;

  return jsonb_build_object('allowed', true, 'reason', null);
end;
$$;

create function public.mfa_confirm_enrollment(
  p_user uuid,
  p_enrollment_id uuid,
  p_used_step bigint,
  p_backup_hashes text[],
  p_batch_id uuid,
  p_pending_digest text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row private.user_totp%rowtype;
  v_was_enrolled boolean;
  v_hash text;
  v_now timestamptz := clock_timestamp();
  v_count integer := 0;
  v_pending_id uuid;
  v_pending_session_id uuid;
begin
  select * into v_row from private.user_totp where user_id = p_user for update;
  if not found or v_row.pending_enrollment_id is distinct from p_enrollment_id then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_row.pending_expires_at <= v_now then
    return jsonb_build_object('result', 'expired');
  end if;

  -- Re-enrollment path must atomically verify mandatory enrollment state, lock the
  -- live upstream session, and consume its matching live pending challenge before
  -- committing the new factor.
  if p_pending_digest is not null then
    if not (
      v_row.must_re_enroll = true
      or (v_row.enabled_at is null and private.mfa_user_required_by_platform(p_user))
    ) then
      return jsonb_build_object('result', 'already_enrolled');
    end if;

    select id, session_id into v_pending_id, v_pending_session_id
    from private.mfa_pending_sign_ins
    where token_digest = p_pending_digest
      and user_id = p_user
      and purpose = 'mfa_re_enroll'
      and consumed_at is null
      and cancelled_at is null
      and expires_at > v_now
      and failed_attempts < max_attempts
    for update;

    if not found then
      return jsonb_build_object('result', 'pending_invalid');
    end if;

    perform 1
    from auth.sessions s
    where s.id = v_pending_session_id
      and s.user_id = p_user
      and (s.not_after is null or s.not_after > v_now)
    for share;

    if not found then
      update private.mfa_pending_sign_ins
      set cancelled_at = v_now
      where id = v_pending_id;
      return jsonb_build_object('result', 'pending_invalid');
    end if;

    update private.mfa_pending_sign_ins
    set consumed_at = v_now
    where id = v_pending_id;
  end if;

  v_was_enrolled := v_row.enabled_at is not null;

  update private.user_totp
  set secret_ciphertext = pending_secret_ciphertext,
      pending_secret_ciphertext = null,
      pending_enrollment_id = null,
      pending_expires_at = null,
      enabled_at = coalesce(enabled_at, v_now),
      must_re_enroll = false,
      last_used_step = p_used_step,
      verified_at = v_now,
      backup_codes_generated_at = case when array_length(p_backup_hashes, 1) > 0 then v_now else backup_codes_generated_at end,
      revision = revision + 1,
      updated_at = v_now
  where user_id = p_user
  returning * into v_row;

  -- Invalidate all sibling pending sign-ins and outstanding action confirmations
  -- whenever a factor is enrolled or replaced.
  delete from private.mfa_pending_sign_ins where user_id = p_user;
  delete from private.mfa_confirmations where user_id = p_user;

  delete from private.user_backup_codes where user_id = p_user;
  if p_backup_hashes is not null then
    foreach v_hash in array p_backup_hashes loop
      insert into private.user_backup_codes (user_id, code_hash, batch_id, created_at)
      values (p_user, v_hash, p_batch_id, v_now);
      v_count := v_count + 1;
    end loop;
  end if;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  select u.id, left(coalesce(u.raw_user_meta_data->>'full_name', u.email, ''), 120), 'accounts',
         case when v_was_enrolled then 'accounts.mfa_replaced' else 'accounts.mfa_enabled' end,
         jsonb_build_object('targetId', u.id, 'backupCodesIssued', v_count)
  from auth.users u where u.id = p_user;

  return jsonb_build_object(
    'result', 'ok',
    'revision', v_row.revision,
    'backupCodesCount', v_count,
    'replaced', v_was_enrolled
  );
end;
$$;

create function public.mfa_get_verification_state(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_row private.user_totp%rowtype;
begin
  select * into v_row from private.user_totp where user_id = p_user;
  if not found then
    return jsonb_build_object(
      'enrolled', false,
      'mustReEnroll', false,
      'secretCiphertext', null,
      'lastUsedStep', null,
      'revision', 1
    );
  end if;
  return jsonb_build_object(
    'enrolled', (v_row.enabled_at is not null),
    'mustReEnroll', v_row.must_re_enroll,
    'secretCiphertext', case when v_row.enabled_at is not null then v_row.secret_ciphertext else null end,
    'lastUsedStep', v_row.last_used_step,
    'revision', v_row.revision
  );
end;
$$;

create function public.mfa_record_totp_step(
  p_user uuid,
  p_step bigint,
  p_expected_revision integer default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row private.user_totp%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  select * into v_row from private.user_totp where user_id = p_user for update;
  if not found or v_row.enabled_at is null then
    return jsonb_build_object('result', 'not_enrolled');
  end if;
  if p_expected_revision is not null and v_row.revision is distinct from p_expected_revision then
    return jsonb_build_object('result', 'revision_conflict');
  end if;
  if v_row.last_used_step is not null and p_step <= v_row.last_used_step then
    return jsonb_build_object('result', 'replayed');
  end if;

  update private.user_totp
  set last_used_step = p_step,
      verified_at = v_now,
      updated_at = v_now
  where user_id = p_user;

  return jsonb_build_object('result', 'ok', 'step', p_step, 'revision', v_row.revision);
end;
$$;

create function public.mfa_list_unused_backup_codes(p_user uuid)
returns table(id uuid, code_hash text)
language sql stable security definer set search_path = '' as $$
  select c.id, c.code_hash
  from private.user_backup_codes c
  where c.user_id = p_user and c.used_at is null
  order by c.created_at, c.id;
$$;

create function public.mfa_consume_backup_code(p_user uuid, p_code_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_used uuid;
  v_remaining integer;
begin
  update private.user_backup_codes
  set used_at = clock_timestamp()
  where id = p_code_id
    and user_id = p_user
    and used_at is null
  returning id into v_used;

  if not found then
    return jsonb_build_object('result', 'already_used');
  end if;

  select count(*)::integer into v_remaining
  from private.user_backup_codes
  where user_id = p_user and used_at is null;

  update private.user_totp
  set verified_at = clock_timestamp(),
      updated_at = clock_timestamp()
  where user_id = p_user;

  return jsonb_build_object('result', 'ok', 'remaining', v_remaining);
end;
$$;

create function public.mfa_replace_backup_codes(
  p_user uuid,
  p_backup_hashes text[],
  p_batch_id uuid,
  p_expected_revision integer default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row private.user_totp%rowtype;
  v_hash text;
  v_now timestamptz := clock_timestamp();
  v_count integer := 0;
begin
  select * into v_row from private.user_totp where user_id = p_user for update;
  if not found or v_row.enabled_at is null then
    return jsonb_build_object('result', 'not_enrolled');
  end if;
  if p_expected_revision is not null and v_row.revision is distinct from p_expected_revision then
    return jsonb_build_object('result', 'revision_conflict');
  end if;

  delete from private.user_backup_codes where user_id = p_user;
  foreach v_hash in array p_backup_hashes loop
    insert into private.user_backup_codes (user_id, code_hash, batch_id, created_at)
    values (p_user, v_hash, p_batch_id, v_now);
    v_count := v_count + 1;
  end loop;

  update private.user_totp
  set backup_codes_generated_at = v_now,
      revision = revision + 1,
      updated_at = v_now
  where user_id = p_user
  returning * into v_row;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  select u.id, left(coalesce(u.raw_user_meta_data->>'full_name', u.email, ''), 120), 'accounts',
         'accounts.mfa_backup_codes_regenerated',
         jsonb_build_object('targetId', u.id, 'count', v_count)
  from auth.users u where u.id = p_user;

  return jsonb_build_object('result', 'ok', 'count', v_count, 'revision', v_row.revision);
end;
$$;

create function public.mfa_disable(
  p_user uuid,
  p_expected_revision integer default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row private.user_totp%rowtype;
  v_now timestamptz := clock_timestamp();
  v_revoked integer := 0;
begin
  -- Serialize against workspace require_mfa and platform flag toggles.
  perform 1 from public.platform_setup where singleton for share;

  select * into v_row from private.user_totp where user_id = p_user for update;
  if not found or v_row.enabled_at is null then
    return jsonb_build_object('result', 'not_enrolled');
  end if;
  if p_expected_revision is not null and v_row.revision is distinct from p_expected_revision then
    return jsonb_build_object('result', 'revision_conflict');
  end if;

  if exists (
    select 1
    from public.workspace_memberships m
    join public.workspaces w on w.id = m.workspace_id
    where m.user_id = p_user
      and m.status = 'active'
      and w.lifecycle_state in ('active', 'deleted')
      and w.require_mfa = true
  ) then
    return jsonb_build_object('result', 'required_by_workspace');
  end if;

  if private.mfa_user_required_by_platform(p_user) then
    return jsonb_build_object('result', 'required_by_platform');
  end if;

  delete from private.user_backup_codes where user_id = p_user;
  delete from private.mfa_pending_sign_ins where user_id = p_user;
  delete from private.mfa_confirmations where user_id = p_user;

  update private.user_totp
  set secret_ciphertext = null,
      pending_secret_ciphertext = null,
      pending_enrollment_id = null,
      pending_expires_at = null,
      enabled_at = null,
      backup_codes_generated_at = null,
      revision = revision + 1,
      updated_at = v_now
  where user_id = p_user;

  delete from auth.sessions where user_id = p_user;
  get diagnostics v_revoked = row_count;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  select u.id, left(coalesce(u.raw_user_meta_data->>'full_name', u.email, ''), 120), 'accounts',
         'accounts.mfa_disabled',
         jsonb_build_object('targetId', u.id, 'sessionsRevoked', v_revoked)
  from auth.users u where u.id = p_user;

  return jsonb_build_object('result', 'ok', 'sessionsRevoked', v_revoked);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Pending sign-ins, action confirmations, and shared rate limiting
-- ---------------------------------------------------------------------------

create function public.mfa_create_pending_sign_in(
  p_digest text,
  p_user uuid,
  p_session_id uuid,
  p_purpose text,
  p_tokens_ciphertext text,
  p_expires_at timestamptz,
  p_max_attempts integer default 5
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  delete from private.mfa_pending_sign_ins
  where expires_at <= clock_timestamp() - interval '1 hour';

  insert into private.mfa_pending_sign_ins (
    token_digest, user_id, session_id, purpose, tokens_ciphertext, max_attempts, expires_at
  ) values (
    p_digest, p_user, p_session_id, p_purpose, p_tokens_ciphertext, p_max_attempts, p_expires_at
  );

  return jsonb_build_object('result', 'ok', 'expiresAt', p_expires_at);
end;
$$;

create function public.mfa_get_pending_sign_in(p_digest text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_row private.mfa_pending_sign_ins%rowtype;
begin
  select * into v_row from private.mfa_pending_sign_ins where token_digest = p_digest;
  if not found or v_row.consumed_at is not null or v_row.cancelled_at is not null then
    return jsonb_build_object('result', 'invalid');
  end if;
  if v_row.expires_at <= clock_timestamp() then
    return jsonb_build_object('result', 'expired');
  end if;
  if v_row.failed_attempts >= v_row.max_attempts then
    return jsonb_build_object('result', 'exhausted');
  end if;
  if not exists (
    select 1 from auth.sessions s
    where s.id = v_row.session_id
      and s.user_id = v_row.user_id
      and (s.not_after is null or s.not_after > clock_timestamp())
  ) then
    return jsonb_build_object('result', 'invalid');
  end if;

  return jsonb_build_object(
    'result', 'ok',
    'userId', v_row.user_id,
    'sessionId', v_row.session_id,
    'purpose', v_row.purpose,
    'tokensCiphertext', v_row.tokens_ciphertext,
    'failedAttempts', v_row.failed_attempts,
    'maxAttempts', v_row.max_attempts,
    'expiresAt', v_row.expires_at
  );
end;
$$;

create function public.mfa_fail_pending_sign_in(p_digest text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row private.mfa_pending_sign_ins%rowtype;
begin
  update private.mfa_pending_sign_ins
  set failed_attempts = failed_attempts + 1,
      cancelled_at = case
        when failed_attempts + 1 >= max_attempts then clock_timestamp()
        else cancelled_at
      end
  where token_digest = p_digest
    and consumed_at is null
    and cancelled_at is null
  returning * into v_row;

  if not found then
    return jsonb_build_object('attempts', 0, 'exhausted', true, 'userId', null);
  end if;

  return jsonb_build_object(
    'attempts', v_row.failed_attempts,
    'exhausted', (v_row.failed_attempts >= v_row.max_attempts),
    'userId', v_row.user_id
  );
end;
$$;

create function public.mfa_consume_pending_sign_in(p_digest text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row private.mfa_pending_sign_ins%rowtype;
begin
  update private.mfa_pending_sign_ins
  set consumed_at = clock_timestamp()
  where token_digest = p_digest
    and consumed_at is null
    and cancelled_at is null
    and expires_at > clock_timestamp()
    and failed_attempts < max_attempts
  returning * into v_row;

  if not found then
    return jsonb_build_object('result', 'invalid');
  end if;

  return jsonb_build_object(
    'result', 'ok',
    'userId', v_row.user_id,
    'sessionId', v_row.session_id,
    'purpose', v_row.purpose
  );
end;
$$;

create function public.mfa_cancel_pending_sign_in(p_digest text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row private.mfa_pending_sign_ins%rowtype;
begin
  update private.mfa_pending_sign_ins
  set cancelled_at = coalesce(cancelled_at, clock_timestamp())
  where token_digest = p_digest
  returning * into v_row;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  return jsonb_build_object(
    'result', 'ok',
    'tokensCiphertext', v_row.tokens_ciphertext
  );
end;
$$;

create function public.mfa_check_rate_limit(
  p_key text,
  p_window_seconds integer,
  p_max_attempts integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_row private.mfa_rate_limits%rowtype;
  v_retry integer;
begin
  delete from private.mfa_rate_limits where expires_at <= v_now;

  insert into private.mfa_rate_limits (bucket_key, attempts, window_started_at, expires_at)
  values (p_key, 1, v_now, v_now + make_interval(secs => p_window_seconds))
  on conflict (bucket_key) do update
    set attempts = case
          when private.mfa_rate_limits.expires_at <= v_now then 1
          else private.mfa_rate_limits.attempts + 1
        end,
        window_started_at = case
          when private.mfa_rate_limits.expires_at <= v_now then v_now
          else private.mfa_rate_limits.window_started_at
        end,
        expires_at = case
          when private.mfa_rate_limits.expires_at <= v_now
            then v_now + make_interval(secs => p_window_seconds)
          else private.mfa_rate_limits.expires_at
        end
  returning * into v_row;

  if v_row.attempts > p_max_attempts then
    v_retry := greatest(1, ceil(extract(epoch from (v_row.expires_at - v_now)))::integer);
    return jsonb_build_object('allowed', false, 'retryAfter', v_retry, 'attempts', v_row.attempts);
  end if;

  return jsonb_build_object('allowed', true, 'retryAfter', 0, 'attempts', v_row.attempts);
end;
$$;

create function public.mfa_clear_rate_limit(p_key text)
returns void language sql security definer set search_path = '' as $$
  delete from private.mfa_rate_limits where bucket_key = p_key;
$$;

create function public.mfa_create_confirmation(
  p_digest text,
  p_user uuid,
  p_session_id uuid,
  p_action text,
  p_expires_at timestamptz,
  p_target_user_id uuid default null,
  p_target_revision integer default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_rev integer := p_target_revision;
begin
  delete from private.mfa_confirmations where expires_at <= clock_timestamp() - interval '1 hour';

  if v_rev is null and p_action in ('enroll', 'replace', 'backup_codes', 'disable') then
    select coalesce(revision, 1) into v_rev
    from private.user_totp
    where user_id = p_user;
    v_rev := coalesce(v_rev, 1);
  end if;

  insert into private.mfa_confirmations (
    token_digest, user_id, session_id, action, target_user_id, target_revision, expires_at
  ) values (
    p_digest, p_user, p_session_id, p_action, p_target_user_id, v_rev, p_expires_at
  );

  return jsonb_build_object('result', 'ok', 'expiresAt', p_expires_at);
end;
$$;

create function public.mfa_consume_confirmation(
  p_digest text,
  p_user uuid,
  p_action text,
  p_target_user_id uuid default null,
  p_session_id uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row private.mfa_confirmations%rowtype;
  v_current_rev integer;
begin
  if p_action in ('enroll', 'replace', 'backup_codes', 'disable') then
    select coalesce(revision, 1) into v_current_rev
    from private.user_totp
    where user_id = p_user;
    v_current_rev := coalesce(v_current_rev, 1);
  end if;

  update private.mfa_confirmations
  set used_at = clock_timestamp()
  where token_digest = p_digest
    and user_id = p_user
    and action = p_action
    and (p_target_user_id is null or target_user_id = p_target_user_id)
    and (p_session_id is null or session_id = p_session_id)
    and (v_current_rev is null or target_revision is null or target_revision = v_current_rev)
    and used_at is null
    and expires_at > clock_timestamp()
  returning * into v_row;

  if not found then
    return jsonb_build_object('result', 'invalid');
  end if;

  return jsonb_build_object(
    'result', 'ok',
    'targetUserId', v_row.target_user_id,
    'targetRevision', v_row.target_revision
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Workspace MFA requirement RPC
-- ---------------------------------------------------------------------------

create function public.mfa_set_workspace_requirement(
  p_actor uuid,
  p_workspace_id uuid,
  p_required boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_ws public.workspaces%rowtype;
begin
  -- Serialize with platform twoStepSignIn close.
  perform 1 from public.platform_setup where singleton for share;

  if not exists (
    select 1 from public.workspace_memberships
    where workspace_id = p_workspace_id
      and user_id = p_actor
      and role = 'owner'
      and status = 'active'
  ) then
    return jsonb_build_object('result', 'forbidden');
  end if;

  if not exists (
    select 1 from private.user_totp
    where user_id = p_actor and enabled_at is not null
  ) then
    return jsonb_build_object('result', 'owner_mfa_required');
  end if;

  if p_required and not private.mfa_two_step_setup_allowed() then
    return jsonb_build_object('result', 'setup_closed');
  end if;

  select * into v_ws
  from public.workspaces
  where id = p_workspace_id and lifecycle_state = 'active'
  for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  update public.workspaces
  set require_mfa = p_required
  where id = p_workspace_id;

  return jsonb_build_object('result', 'ok', 'workspaceId', p_workspace_id, 'requireMfa', p_required);
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. 24-hour Assisted Recovery RPCs
-- ---------------------------------------------------------------------------

create function public.mfa_lookup_recovery_target(
  p_actor uuid,
  p_email text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
  v_target record;
  v_totp private.user_totp%rowtype;
  v_case jsonb;
begin
  if not exists (select 1 from public.platform_setup where singleton and owner_id = p_actor) then
    return jsonb_build_object('result', 'forbidden');
  end if;

  select count(*)::integer into v_count
  from auth.users u
  where lower(u.email) = lower(btrim(p_email))
    and to_jsonb(u)->>'deleted_at' is null;

  if v_count = 0 then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_count > 1 then
    return jsonb_build_object('result', 'ambiguous');
  end if;

  select u.id, u.email, coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', split_part(u.email, '@', 1)) as name
  into v_target
  from auth.users u
  where lower(u.email) = lower(btrim(p_email))
    and to_jsonb(u)->>'deleted_at' is null;

  if v_target.id = p_actor then
    return jsonb_build_object('result', 'self_recovery_requires_server');
  end if;

  select * into v_totp from private.user_totp where user_id = v_target.id;

  select jsonb_build_object(
    'id', r.id,
    'referenceCode', r.reference_code,
    'state', r.state,
    'requestedAt', r.requested_at,
    'completesAt', r.completes_at,
    'revision', r.revision
  ) into v_case
  from private.mfa_recovery_requests r
  where r.target_user_id = v_target.id
    and r.state in ('scheduled', 'applying')
  limit 1;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  select p_actor, left(coalesce(u.raw_user_meta_data->>'full_name', u.email, ''), 120), 'accounts',
         'accounts.mfa_recovery_lookup',
         jsonb_build_object('targetId', v_target.id)
  from auth.users u where u.id = p_actor;

  return jsonb_build_object(
    'result', 'ok',
    'target', jsonb_build_object(
      'id', v_target.id,
      'email', v_target.email,
      'name', v_target.name,
      'enrolled', (v_totp.enabled_at is not null),
      'mustReEnroll', coalesce(v_totp.must_re_enroll, false),
      'revision', coalesce(v_totp.revision, 1)
    ),
    'activeCase', v_case
  );
end;
$$;

create function public.mfa_create_recovery_request(
  p_actor uuid,
  p_actor_name text,
  p_target_user_id uuid,
  p_verification_method text,
  p_reason text,
  p_reference_code text,
  p_cancel_token_digest text default null,
  p_confirmation_digest text default null,
  p_session_id uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_completes timestamptz := v_now + interval '24 hours';
  v_target_email text;
  v_row private.mfa_recovery_requests%rowtype;
  v_conf private.mfa_confirmations%rowtype;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then
    return jsonb_build_object('result', 'forbidden');
  end if;

  if p_target_user_id = p_actor then
    return jsonb_build_object('result', 'self_recovery_requires_server');
  end if;

  if p_confirmation_digest is null then
    return jsonb_build_object('result', 'proof_required');
  end if;

  update private.mfa_confirmations
  set used_at = v_now
  where token_digest = p_confirmation_digest
    and user_id = p_actor
    and action = 'recovery_schedule'
    and target_user_id = p_target_user_id
    and (p_session_id is null or session_id = p_session_id)
    and used_at is null
    and expires_at > v_now
  returning * into v_conf;

  if not found then
    return jsonb_build_object('result', 'proof_required');
  end if;

  select u.email into v_target_email
  from auth.users u
  where u.id = p_target_user_id and to_jsonb(u)->>'deleted_at' is null
  for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if exists (select 1 from private.account_deletion_jobs where user_id = p_target_user_id) then
    return jsonb_build_object('result', 'account_deleting');
  end if;

  if exists (
    select 1 from private.mfa_recovery_requests
    where target_user_id = p_target_user_id and state in ('scheduled', 'applying')
  ) then
    return jsonb_build_object('result', 'recovery_in_progress');
  end if;

  insert into private.mfa_recovery_requests (
    target_user_id,
    requested_by,
    reference_code,
    state,
    verification_method,
    reason,
    requested_at,
    completes_at,
    cancel_token_digest
  ) values (
    p_target_user_id,
    p_actor,
    p_reference_code,
    'scheduled',
    p_verification_method,
    btrim(p_reason),
    v_now,
    v_completes,
    p_cancel_token_digest
  )
  returning * into v_row;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, after, note)
  values (
    p_actor,
    left(p_actor_name, 120),
    'accounts',
    'accounts.mfa_recovery_requested',
    jsonb_build_object(
      'requestId', v_row.id,
      'targetId', p_target_user_id,
      'verificationMethod', p_verification_method,
      'completesAt', v_row.completes_at
    ),
    left(btrim(p_reason), 280)
  );

  return jsonb_build_object(
    'result', 'ok',
    'id', v_row.id,
    'targetUserId', v_row.target_user_id,
    'targetEmail', v_target_email,
    'referenceCode', v_row.reference_code,
    'state', v_row.state,
    'requestedAt', v_row.requested_at,
    'completesAt', v_row.completes_at,
    'revision', v_row.revision
  );
end;
$$;

create function public.mfa_get_recovery_request(p_actor uuid, p_request_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_row private.mfa_recovery_requests%rowtype;
begin
  if not exists (select 1 from public.platform_setup where singleton and owner_id = p_actor) then
    return jsonb_build_object('result', 'forbidden');
  end if;

  select * into v_row from private.mfa_recovery_requests where id = p_request_id;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  return jsonb_build_object(
    'result', 'ok',
    'id', v_row.id,
    'targetUserId', v_row.target_user_id,
    'requestedBy', v_row.requested_by,
    'referenceCode', v_row.reference_code,
    'state', v_row.state,
    'verificationMethod', v_row.verification_method,
    'reason', v_row.reason,
    'requestedAt', v_row.requested_at,
    'completesAt', v_row.completes_at,
    'cancelledAt', v_row.cancelled_at,
    'completedAt', v_row.completed_at,
    'revision', v_row.revision,
    'noticeStatus', v_row.notice_status
  );
end;
$$;

create function public.mfa_list_recovery_requests(
  p_actor uuid,
  p_state text default null,
  p_limit integer default 50
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.platform_setup where singleton and owner_id = p_actor) then
    return jsonb_build_object('result', 'forbidden');
  end if;

  return jsonb_build_object(
    'result', 'ok',
    'items', coalesce((
      select jsonb_agg(item)
      from (
        select jsonb_build_object(
          'id', r.id,
          'targetUserId', r.target_user_id,
          'requestedBy', r.requested_by,
          'referenceCode', r.reference_code,
          'state', r.state,
          'verificationMethod', r.verification_method,
          'reason', r.reason,
          'requestedAt', r.requested_at,
          'completesAt', r.completes_at,
          'cancelledAt', r.cancelled_at,
          'completedAt', r.completed_at,
          'revision', r.revision,
          'noticeStatus', r.notice_status
        ) as item
        from private.mfa_recovery_requests r
        where (p_state is null or r.state = p_state)
        order by r.requested_at desc
        limit least(greatest(coalesce(p_limit, 50), 1), 100)
      ) sub
    ), '[]'::jsonb)
  );
end;
$$;

create function public.mfa_cancel_recovery_request(
  p_request_id uuid,
  p_actor uuid,
  p_actor_name text,
  p_actor_kind text,
  p_reason text default null,
  p_revision integer default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row private.mfa_recovery_requests%rowtype;
  v_is_owner boolean;
  v_now timestamptz := clock_timestamp();
begin
  select exists (
    select 1 from public.platform_setup where singleton and owner_id = p_actor
  ) into v_is_owner;

  select * into v_row from private.mfa_recovery_requests where id = p_request_id for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if p_actor_kind = 'platform_owner' then
    if not v_is_owner then
      return jsonb_build_object('result', 'forbidden');
    end if;
  elsif p_actor_kind = 'user' then
    if v_row.target_user_id <> p_actor then
      return jsonb_build_object('result', 'not_found');
    end if;
  else
    return jsonb_build_object('result', 'forbidden');
  end if;

  if v_row.state = 'completed' then
    return jsonb_build_object('result', 'already_completed');
  end if;
  if v_row.state = 'applying' then
    return jsonb_build_object('result', 'reset_already_applying');
  end if;
  if v_row.state = 'cancelled' then
    return jsonb_build_object('result', 'ok', 'id', v_row.id, 'targetUserId', v_row.target_user_id);
  end if;
  if p_revision is not null and v_row.revision <> p_revision then
    return jsonb_build_object('result', 'revision_conflict');
  end if;

  update private.mfa_recovery_requests
  set state = 'cancelled',
      cancelled_at = v_now,
      cancelled_by = p_actor,
      cancel_reason = nullif(left(btrim(coalesce(p_reason, '')), 500), ''),
      cancel_token_digest = null,
      revision = revision + 1
  where id = p_request_id
  returning * into v_row;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, after, note)
  values (
    p_actor,
    left(p_actor_name, 120),
    'accounts',
    'accounts.mfa_recovery_cancelled',
    jsonb_build_object(
      'requestId', v_row.id,
      'targetId', v_row.target_user_id,
      'cancelledByKind', p_actor_kind
    ),
    nullif(left(btrim(coalesce(p_reason, '')), 280), '')
  );

  return jsonb_build_object(
    'result', 'ok',
    'id', v_row.id,
    'targetUserId', v_row.target_user_id,
    'cancelledAt', v_row.cancelled_at,
    'revision', v_row.revision
  );
end;
$$;

create function public.mfa_cancel_recovery_by_veto(p_cancel_token_digest text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row private.mfa_recovery_requests%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  select * into v_row
  from private.mfa_recovery_requests
  where cancel_token_digest = p_cancel_token_digest
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_row.state in ('applying', 'completed') then
    return jsonb_build_object('result', 'reset_already_applying');
  end if;
  if v_row.state = 'cancelled' then
    return jsonb_build_object('result', 'not_found');
  end if;

  update private.mfa_recovery_requests
  set state = 'cancelled',
      cancelled_at = v_now,
      cancel_reason = 'Cancelled via email veto link.',
      cancel_token_digest = null,
      revision = revision + 1
  where id = v_row.id
  returning * into v_row;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  values (
    v_row.target_user_id,
    'Email veto link',
    'accounts',
    'accounts.mfa_recovery_cancelled',
    jsonb_build_object(
      'requestId', v_row.id,
      'targetId', v_row.target_user_id,
      'cancelledByKind', 'email_veto'
    )
  );

  return jsonb_build_object(
    'result', 'ok',
    'id', v_row.id,
    'targetUserId', v_row.target_user_id
  );
end;
$$;

create function public.mfa_claim_due_recovery_requests(p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_items jsonb;
begin
  with due as (
    select r.id
    from private.mfa_recovery_requests r
    where (
      (r.state = 'scheduled' and r.completes_at <= v_now)
      or (r.state = 'applying' and r.lease_expires_at is not null and r.lease_expires_at <= v_now)
    )
    order by r.completes_at
    limit least(greatest(coalesce(p_limit, 10), 1), 50)
    for update skip locked
  ), claimed as (
    update private.mfa_recovery_requests r
    set state = 'applying',
        lease_token = gen_random_uuid(),
        lease_expires_at = v_now + interval '5 minutes',
        revision = r.revision + 1
    from due
    where r.id = due.id
    returning r.id, r.target_user_id, r.lease_token, r.completes_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'targetUserId', c.target_user_id,
    'leaseToken', c.lease_token,
    'completesAt', c.completes_at
  )), '[]'::jsonb) into v_items
  from claimed c;

  return jsonb_build_object('items', v_items);
end;
$$;

create function public.mfa_complete_recovery_request(
  p_request_id uuid,
  p_lease_token uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_row private.mfa_recovery_requests%rowtype;
  v_current_owner uuid;
  v_revoked integer := 0;
begin
  select owner_id into v_current_owner from public.platform_setup where singleton for share;

  select * into v_row from private.mfa_recovery_requests where id = p_request_id for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_row.state = 'completed' then
    return jsonb_build_object(
      'result', 'ok',
      'id', v_row.id,
      'targetUserId', v_row.target_user_id,
      'completedAt', v_row.completed_at,
      'sessionsRevoked', 0,
      'revision', v_row.revision,
      'alreadyCompleted', true
    );
  end if;
  if v_row.state = 'cancelled' then
    return jsonb_build_object('result', 'cancelled');
  end if;

  -- Strict 24-hour wait enforcement at completion time.
  if v_row.completes_at > v_now then
    return jsonb_build_object(
      'result', 'wait_not_elapsed',
      'completesAt', v_row.completes_at
    );
  end if;

  if p_lease_token is not null and v_row.lease_token is distinct from p_lease_token then
    return jsonb_build_object('result', 'lease_lost');
  end if;

  if v_row.requested_by is null or v_current_owner is distinct from v_row.requested_by then
    update private.mfa_recovery_requests
    set state = 'cancelled',
        cancelled_at = v_now,
        cancel_reason = 'Approving platform owner is no longer active.',
        cancel_token_digest = null,
        lease_token = null,
        lease_expires_at = null,
        revision = revision + 1
    where id = p_request_id;
    return jsonb_build_object('result', 'owner_changed');
  end if;

  -- Disable 2FA, wipe secret & backup codes, and set durable re-enrollment gate.
  delete from private.user_backup_codes where user_id = v_row.target_user_id;
  delete from private.mfa_pending_sign_ins where user_id = v_row.target_user_id;
  delete from private.mfa_confirmations where user_id = v_row.target_user_id;

  insert into private.user_totp (
    user_id, secret_ciphertext, enabled_at, must_re_enroll, revision, updated_at
  ) values (
    v_row.target_user_id, null, null, true, 1, v_now
  )
  on conflict (user_id) do update
    set secret_ciphertext = null,
        pending_secret_ciphertext = null,
        pending_enrollment_id = null,
        pending_expires_at = null,
        enabled_at = null,
        must_re_enroll = true,
        backup_codes_generated_at = null,
        revision = private.user_totp.revision + 1,
        updated_at = v_now;

  -- Revoke every session for the target account.
  delete from auth.sessions where user_id = v_row.target_user_id;
  get diagnostics v_revoked = row_count;

  update private.mfa_recovery_requests
  set state = 'completed',
      completed_at = v_now,
      cancel_token_digest = null,
      lease_token = null,
      lease_expires_at = null,
      revision = revision + 1
  where id = p_request_id
  returning * into v_row;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, after)
  values (
    v_row.requested_by,
    'Assisted recovery',
    'accounts',
    'accounts.mfa_recovery_completed',
    jsonb_build_object(
      'requestId', v_row.id,
      'targetId', v_row.target_user_id,
      'sessionsRevoked', v_revoked,
      'completedAt', v_row.completed_at
    )
  );

  return jsonb_build_object(
    'result', 'ok',
    'id', v_row.id,
    'targetUserId', v_row.target_user_id,
    'completedAt', v_row.completed_at,
    'sessionsRevoked', v_revoked,
    'revision', v_row.revision
  );
end;
$$;

create function public.mfa_update_recovery_notice_status(
  p_request_id uuid,
  p_notice_status jsonb
) returns void language sql security definer set search_path = '' as $$
  update private.mfa_recovery_requests
  set notice_status = coalesce(notice_status, '{}'::jsonb) || coalesce(p_notice_status, '{}'::jsonb)
  where id = p_request_id;
$$;

-- ---------------------------------------------------------------------------
-- 9. Explicit RPC grants (service_role only)
-- ---------------------------------------------------------------------------

revoke all on function
  public.mfa_get_status(uuid),
  public.mfa_check_access(uuid, uuid),
  public.mfa_start_enrollment(uuid, text, uuid, timestamptz, integer, boolean),
  public.mfa_get_pending_enrollment(uuid, uuid),
  public.mfa_confirm_enrollment(uuid, uuid, bigint, text[], uuid, text),
  public.mfa_get_verification_state(uuid),
  public.mfa_record_totp_step(uuid, bigint, integer),
  public.mfa_list_unused_backup_codes(uuid),
  public.mfa_consume_backup_code(uuid, uuid),
  public.mfa_replace_backup_codes(uuid, text[], uuid, integer),
  public.mfa_disable(uuid, integer),
  public.mfa_create_pending_sign_in(text, uuid, uuid, text, text, timestamptz, integer),
  public.mfa_get_pending_sign_in(text),
  public.mfa_fail_pending_sign_in(text),
  public.mfa_consume_pending_sign_in(text),
  public.mfa_cancel_pending_sign_in(text),
  public.mfa_check_rate_limit(text, integer, integer),
  public.mfa_clear_rate_limit(text),
  public.mfa_create_confirmation(text, uuid, uuid, text, timestamptz, uuid, integer),
  public.mfa_consume_confirmation(text, uuid, text, uuid, uuid),
  public.mfa_set_workspace_requirement(uuid, uuid, boolean),
  public.mfa_lookup_recovery_target(uuid, text),
  public.mfa_create_recovery_request(uuid, text, uuid, text, text, text, text, text, uuid),
  public.mfa_get_recovery_request(uuid, uuid),
  public.mfa_list_recovery_requests(uuid, text, integer),
  public.mfa_cancel_recovery_request(uuid, uuid, text, text, text, integer),
  public.mfa_cancel_recovery_by_veto(text),
  public.mfa_claim_due_recovery_requests(integer),
  public.mfa_complete_recovery_request(uuid, uuid),
  public.mfa_update_recovery_notice_status(uuid, jsonb)
from public, anon, authenticated;

grant execute on function
  public.mfa_get_status(uuid),
  public.mfa_check_access(uuid, uuid),
  public.mfa_start_enrollment(uuid, text, uuid, timestamptz, integer, boolean),
  public.mfa_get_pending_enrollment(uuid, uuid),
  public.mfa_confirm_enrollment(uuid, uuid, bigint, text[], uuid, text),
  public.mfa_get_verification_state(uuid),
  public.mfa_record_totp_step(uuid, bigint, integer),
  public.mfa_list_unused_backup_codes(uuid),
  public.mfa_consume_backup_code(uuid, uuid),
  public.mfa_replace_backup_codes(uuid, text[], uuid, integer),
  public.mfa_disable(uuid, integer),
  public.mfa_create_pending_sign_in(text, uuid, uuid, text, text, timestamptz, integer),
  public.mfa_get_pending_sign_in(text),
  public.mfa_fail_pending_sign_in(text),
  public.mfa_consume_pending_sign_in(text),
  public.mfa_cancel_pending_sign_in(text),
  public.mfa_check_rate_limit(text, integer, integer),
  public.mfa_clear_rate_limit(text),
  public.mfa_create_confirmation(text, uuid, uuid, text, timestamptz, uuid, integer),
  public.mfa_consume_confirmation(text, uuid, text, uuid, uuid),
  public.mfa_set_workspace_requirement(uuid, uuid, boolean),
  public.mfa_lookup_recovery_target(uuid, text),
  public.mfa_create_recovery_request(uuid, text, uuid, text, text, text, text, text, uuid),
  public.mfa_get_recovery_request(uuid, uuid),
  public.mfa_list_recovery_requests(uuid, text, integer),
  public.mfa_cancel_recovery_request(uuid, uuid, text, text, text, integer),
  public.mfa_cancel_recovery_by_veto(text),
  public.mfa_claim_due_recovery_requests(integer),
  public.mfa_complete_recovery_request(uuid, uuid),
  public.mfa_update_recovery_notice_status(uuid, jsonb)
to service_role;
