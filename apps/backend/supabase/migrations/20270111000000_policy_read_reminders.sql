-- Once-a-day manual reminder tracking for policy read confirmations (KAN-84).
--
-- Keeps at most one row per policy recording when the last reminder round was claimed.
-- Browser roles have no access; all writes go through the service-role claim_policy_read_reminder
-- RPC so concurrent clicks send at most one round per 24 hours per policy.

create table if not exists public.policy_read_reminders (
  policy_id uuid primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  last_reminded_at timestamptz not null,
  last_reminded_by uuid references auth.users(id) on delete set null,
  constraint policy_read_reminders_policy_fk
    foreign key (policy_id, workspace_id) references public.policies(id, workspace_id)
    on delete cascade
);

alter table public.policy_read_reminders enable row level security;
revoke all on table public.policy_read_reminders
  from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.policy_read_reminders to service_role;

-- Atomically verify caller role, policy state, pending readers, and the 24-hour cooldown.
create or replace function public.claim_policy_read_reminder(
  p_workspace_id uuid,
  p_policy_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_policy record;
  v_now timestamptz := now();
  v_row public.policy_read_reminders%rowtype;
  v_pending_ids uuid[];
  v_next timestamptz;
begin
  -- Lock the workspace row first, matching the repository lock order.
  perform 1 from public.workspaces where id = p_workspace_id for key share;

  -- Lock active Owner/security admin membership for share so removal cannot race past the check.
  perform 1
  from public.workspace_memberships
  where workspace_id = p_workspace_id
    and user_id = p_actor_id
    and status = 'active'
    and role in ('owner', 'security_admin')
  for share;
  if not found then
    return jsonb_build_object('result', 'forbidden');
  end if;

  -- Lock the policy row for share so a concurrent edit, turn-off, or toggle cannot race past.
  select id, workspace_id, name, status, read_confirmation_required, read_confirmation_version
  into v_policy
  from public.policies
  where id = p_policy_id and workspace_id = p_workspace_id
  for share;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if not v_policy.read_confirmation_required then
    return jsonb_build_object('result', 'not_required');
  end if;

  if v_policy.status <> 'active' then
    return jsonb_build_object('result', 'not_active');
  end if;

  -- Collect active members who have not confirmed the current read_confirmation_version.
  select coalesce(array_agg(m.user_id order by m.user_id), '{}'::uuid[])
  into v_pending_ids
  from public.workspace_memberships m
  where m.workspace_id = p_workspace_id
    and m.status = 'active'
    and not exists (
      select 1
      from public.policy_read_confirmations c
      where c.workspace_id = p_workspace_id
        and c.policy_id = p_policy_id
        and c.policy_version = v_policy.read_confirmation_version
        and c.user_id = m.user_id
    );

  if cardinality(v_pending_ids) = 0 then
    select last_reminded_at + interval '24 hours'
    into v_next
    from public.policy_read_reminders
    where policy_id = p_policy_id
      and workspace_id = p_workspace_id
      and last_reminded_at > v_now - interval '24 hours';

    return jsonb_build_object(
      'result', 'nobody_pending',
      'policy_name', v_policy.name,
      'read_confirmation_version', v_policy.read_confirmation_version,
      'next_remind_at', v_next
    );
  end if;

  -- Atomically claim the 24-hour reminder slot for this policy.
  insert into public.policy_read_reminders (
    policy_id, workspace_id, last_reminded_at, last_reminded_by
  ) values (
    p_policy_id, p_workspace_id, v_now, p_actor_id
  )
  on conflict (policy_id) do update
  set last_reminded_at = excluded.last_reminded_at,
      last_reminded_by = excluded.last_reminded_by
  where public.policy_read_reminders.workspace_id = p_workspace_id
    and public.policy_read_reminders.last_reminded_at <= v_now - interval '24 hours'
  returning * into v_row;

  if not found then
    select last_reminded_at + interval '24 hours'
    into v_next
    from public.policy_read_reminders
    where policy_id = p_policy_id
      and workspace_id = p_workspace_id;

    return jsonb_build_object(
      'result', 'cooldown',
      'policy_name', v_policy.name,
      'read_confirmation_version', v_policy.read_confirmation_version,
      'next_remind_at', v_next
    );
  end if;

  return jsonb_build_object(
    'result', 'claimed',
    'policy_name', v_policy.name,
    'read_confirmation_version', v_policy.read_confirmation_version,
    'pending_user_ids', to_jsonb(v_pending_ids),
    'reminded_at', v_row.last_reminded_at,
    'next_remind_at', v_row.last_reminded_at + interval '24 hours'
  );
end;
$$;
revoke all on function public.claim_policy_read_reminder(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_policy_read_reminder(uuid, uuid, uuid)
  to service_role;

-- Release a claimed reminder slot only if it still matches p_reminded_at (used when sending fails).
create or replace function public.release_policy_read_reminder(
  p_workspace_id uuid,
  p_policy_id uuid,
  p_reminded_at timestamptz
)
returns boolean
language sql
security definer
set search_path = ''
as $$
  with removed as (
    delete from public.policy_read_reminders
    where workspace_id = p_workspace_id
      and policy_id = p_policy_id
      and last_reminded_at = p_reminded_at
    returning 1
  )
  select exists (select 1 from removed);
$$;
revoke all on function public.release_policy_read_reminder(uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.release_policy_read_reminder(uuid, uuid, timestamptz)
  to service_role;

-- Remove unread read-request/reminder notifications from earlier versions of the same policy.
create or replace function public.delete_stale_policy_read_notifications(
  p_workspace_id uuid,
  p_policy_id uuid,
  p_current_version integer,
  p_user_ids uuid[] default null
)
returns integer
language sql
security definer
set search_path = ''
as $$
  with removed as (
    delete from public.notifications
    where workspace_id = p_workspace_id
      and type = 'workspace.policy_read_required'
      and read_at is null
      and data->>'policy_id' = p_policy_id::text
      and (data->>'version') ~ '^\d{1,9}$'
      and (data->>'version')::integer < p_current_version
      and (p_user_ids is null or user_id = any(p_user_ids))
    returning 1
  )
  select count(*)::integer from removed;
$$;
revoke all on function public.delete_stale_policy_read_notifications(uuid, uuid, integer, uuid[])
  from public, anon, authenticated;
grant execute on function public.delete_stale_policy_read_notifications(uuid, uuid, integer, uuid[])
  to service_role;
