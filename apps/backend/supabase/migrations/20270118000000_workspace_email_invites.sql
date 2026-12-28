create or replace function public.audit_category(p_action text)
returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_action in (
      'policy.created', 'policy.edited', 'policy.submitted', 'policy.approved', 'policy.rejected',
      'policy.published', 'policy.moved_to_draft', 'policy.turned_on', 'policy.turned_off',
      'policy.deleted', 'policy.exported',
      'policy.read_confirmation_turned_on', 'policy.read_confirmation_turned_off')
      then 'policies'
    when p_action in (
      'label.created', 'label.edited', 'label.deleted', 'label.merged', 'label.policies_changed')
      then 'labels'
    when p_action in (
      'member.invited', 'member.invite_rotated', 'member.invite_cancelled', 'member.joined', 'member.invite_declined',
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

-- Preserve the membership trigger, including code joins, with the source of a personal join.
create or replace function public.audit_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.workspace_memberships%rowtype;
  v_name text;
  v_actor uuid;
  v_invite uuid := nullif(current_setting('zentra.invite_id',true),'')::uuid;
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
        jsonb_strip_nulls(jsonb_build_object('role', new.role,
          'invited', v_invite is not null, 'inviteId', v_invite)));
    end if;
    return null;
  end if;

  if old.status = 'invited' and new.status = 'active' then
    perform public.audit_record(
      new.workspace_id, 'member.joined', 'member', new.id::text, v_name,
      jsonb_strip_nulls(jsonb_build_object('role', new.role,
          'invited', true, 'inviteId', v_invite)));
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

create schema zentra_invites;
revoke all on schema zentra_invites from public, anon, authenticated;

create table public.workspace_email_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces on delete cascade,
  email text not null check (email = lower(btrim(email))),
  creator uuid references auth.users on delete set null,
  role text not null default 'reviewer' check (role = 'reviewer'),
  digest text not null unique check (digest ~ '^[0-9a-f]{64}$'),
  generation integer not null default 1,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  cancelled_at timestamptz,
  consumed_at timestamptz,
  redeemer uuid references auth.users on delete set null,
  -- Snapshot the provider at issuance. A later switch or deletion must not relabel mail.
  delivery_service text check (delivery_service in ('Brevo','Resend','Amazon SES','Other')),
  job_id uuid references public.email_outbox on delete set null,
  check (cancelled_at is null or consumed_at is null)
);
create unique index one_open_invite on public.workspace_email_invites(workspace_id,email)
  where cancelled_at is null and consumed_at is null;
create index invite_page on public.workspace_email_invites(workspace_id,created_at desc,id desc);
create index invite_job on public.workspace_email_invites(job_id) where job_id is not null;
alter table public.workspace_email_invites enable row level security;
revoke all on public.workspace_email_invites from public, anon, authenticated, service_role;
grant select on public.workspace_email_invites to service_role;

-- Removal and leaving delete the membership, disabling keeps it. A role transfer alone does neither.
-- Retire outstanding links and their queued mail before that change commits.
create function zentra_invites.end_membership()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  current_email text;
  retired record;
begin
  select lower(btrim(email)) into current_email from auth.users where id=old.user_id;
  for retired in
    update public.workspace_email_invites
    set cancelled_at=now()
    where workspace_id=old.workspace_id and cancelled_at is null and consumed_at is null
      and (email=lower(btrim(old.email)) or email=current_email or creator=old.user_id)
    returning id,job_id
  loop
    perform public.close_email(retired.job_id,'cancelled','invite_finished');
    if exists(select from public.workspaces where id=old.workspace_id) then
      perform public.audit_record(old.workspace_id,'member.invite_cancelled','member',
        retired.id::text,'','{"role":"reviewer"}');
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function zentra_invites.end_membership() from public, anon, authenticated;
create trigger end_membership_invitations after delete on public.workspace_memberships
  for each row execute function zentra_invites.end_membership();
create trigger disable_membership_invitations after update of status on public.workspace_memberships
  for each row when (new.status = 'disabled' and old.status <> 'disabled')
  execute function zentra_invites.end_membership();

-- One bounded rolling window for successful copy and email issues across API processes.
create table zentra_invites.issues (
  issued timestamptz not null default now(), actor uuid, destination text, workspace uuid, peer text
);
revoke all on zentra_invites.issues from public, anon, authenticated;

create function zentra_invites.service_name(provider text)
returns text language sql immutable strict set search_path = '' as $$
  select case provider when 'brevo' then 'Brevo' when 'resend' then 'Resend'
    when 'ses' then 'Amazon SES' when 'other' then 'Other' end
$$;
revoke all on function zentra_invites.service_name(text) from public, anon, authenticated;

create function zentra_invites.item(i public.workspace_email_invites)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id',i.id,'workspaceId',i.workspace_id,'email',i.email,
    'role',i.role,'generation',i.generation,'createdAt',i.created_at,'expiresAt',i.expires_at,
    'status',case when i.cancelled_at is not null then 'cancelled'
                  when i.consumed_at is not null then 'accepted'
                  when i.expires_at <= now() then 'expired' else 'pending' end,
    'delivery',jsonb_build_object('state',coalesce(j.state,'none'),
      'service',i.delivery_service,'failureCode',j.failure_code,
      'updatedAt',coalesce(j.finished_at,j.created_at)))
  from (select 1) t left join public.email_outbox j on j.id=i.job_id
$$;
revoke all on function zentra_invites.item(public.workspace_email_invites) from public, anon, authenticated;

-- Both recipients and owners use the same locked invitation for all transitions.
create function public.workspace_invitation(p_action text,p_actor uuid,p_input jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ws uuid := (p_input->>'workspace')::uuid;
  v_email text := p_input->>'email';
  i public.workspace_email_invites;
  m public.workspace_memberships;
  service public.email_services;
  settings public.email_settings;
  job jsonb;
  page_size integer;
  destination_key text;
  retry_seconds integer;
  first_member boolean;
  unavailable constant jsonb := '{"status":404,"error":"invite_unavailable"}';
  finished constant jsonb := '{"status":409,"error":"invite_finished"}';
begin
  if p_action in ('inspect','accept') then
    select * into i from public.workspace_email_invites where digest=p_input->>'digest';
    if not found or i.consumed_at is not null or i.cancelled_at is not null
        or i.expires_at <= clock_timestamp() then return unavailable; end if;
    if p_action='inspect' then
      return jsonb_build_object('role',i.role,'expiresAt',i.expires_at,
        'workspaceName',(select name from public.workspaces where id=i.workspace_id),
        'inviterName',coalesce((select nullif(display_name,'') from public.workspace_memberships
          where workspace_id=i.workspace_id and user_id=i.creator),'Workspace owner'),
        'maskedEmail',left(i.email,1)||'***@'||split_part(i.email,'@',2));
    end if;

    -- Lock the current Auth identity, never rely on email claims cached in a session.
    perform 1 from auth.users where id=p_actor and lower(btrim(email))=i.email for update;
    if not found then return '{"status":403,"error":"invite_account_mismatch"}'; end if;
    if exists(select from auth.users where lower(btrim(email))=i.email and id<>p_actor)
      then return unavailable; end if;
    select * into m from public.workspace_memberships
      where workspace_id=i.workspace_id and (user_id=p_actor or lower(email)=i.email)
      order by (status='disabled') desc, (user_id=p_actor) desc nulls last limit 1 for update;
    -- Membership deletion locks the member before retiring their invitations. Follow
    -- that order, then recheck the original digest and lifetime after any wait.
    select * into i from public.workspace_email_invites where digest=p_input->>'digest' for update;
    if not found or i.consumed_at is not null or i.cancelled_at is not null
        or i.expires_at <= clock_timestamp() then return unavailable; end if;
    if m.status='disabled' then return '{"status":403,"error":"membership_disabled"}'; end if;
    if m.user_id is not null and m.user_id<>p_actor then return unavailable; end if;
    perform set_config('zentra.invite_id',i.id::text,true);
    first_member := not exists(select from public.workspace_memberships
      where user_id=p_actor and status='active' and is_default);
    if m.id is null then
      insert into public.workspace_memberships(workspace_id,user_id,email,display_name,role,status,is_default,invited_by)
        values(i.workspace_id,p_actor,i.email,p_input->>'name','reviewer','active',first_member,i.creator);
    elsif m.status='invited' then
      update public.workspace_memberships set user_id=p_actor,email=i.email,display_name=p_input->>'name',
        status='active',role='reviewer',is_default=first_member,invited_by=i.creator,updated_at=now()
        where id=m.id;
    elsif m.user_id is distinct from p_actor then return unavailable;
    end if;
    perform set_config('zentra.invite_id','',true);
    update public.workspace_email_invites set consumed_at=now(),redeemer=p_actor where id=i.id;
    perform public.close_email(i.job_id,'cancelled','invite_finished');
    return jsonb_build_object('success',true,'workspaceId',i.workspace_id,'inviteId',i.id,
      'joined',m.status is distinct from 'active');
  end if;

  perform 1 from public.workspace_memberships where workspace_id=ws and user_id=p_actor
    and role='owner' and status='active' for share;
  if not found then return '{"status":403,"error":"forbidden"}'; end if;
  if p_action='list' then
    page_size := least(100,greatest(1,(p_input->>'limit')::integer));
    return (with page as (
      select t from public.workspace_email_invites t where t.workspace_id=ws and
        (p_input->>'cursor' is null or (t.created_at,t.id) < (select c.created_at,c.id
          from public.workspace_email_invites c where c.workspace_id=ws and c.id=(p_input->>'cursor')::uuid))
        order by t.created_at desc,t.id desc limit page_size+1
    ), numbered as (select t,row_number() over(order by (t).created_at desc,(t).id desc) n from page)
    select jsonb_build_object('activeService',(
      select zentra_invites.service_name(s.provider)
      from public.email_settings e join public.email_services s on e.active_service_id=s.id
      where e.singleton
    ),'items',coalesce(jsonb_agg(zentra_invites.item(t) order by n)
      filter(where n<=page_size),'[]'),'nextCursor',case when count(*)>page_size then
      max((t).id::text) filter(where n=page_size) end) from numbered);
  end if;
  if p_action in ('rotate','destination','cancel') then
    select * into i from public.workspace_email_invites
      where workspace_id=ws and id=(p_input->>'invite')::uuid for update;
    if not found then return '{"status":404,"error":"invite_not_found"}'; end if;
    if p_action='destination' then return jsonb_build_object('email',i.email); end if;
    if i.consumed_at is not null then return finished; end if;
    if p_action='cancel' then
      if i.cancelled_at is null then
        update public.workspace_email_invites set cancelled_at=now() where id=i.id;
        perform public.close_email(i.job_id,'cancelled','invite_finished');
        perform public.audit_record(ws,'member.invite_cancelled','member',i.id::text,'','{"role":"reviewer"}');
      end if;
      return '{}';
    end if;
    if i.cancelled_at is not null then return finished; end if;
    if i.generation is distinct from (p_input->>'generation')::integer or i.email is distinct from v_email
      then return '{"status":409,"error":"generation_conflict"}'; end if;
  elsif p_action='create' then
    select * into i from public.workspace_email_invites where workspace_id=ws and email=v_email
      and cancelled_at is null and consumed_at is null for update;
    if found and i.expires_at>now() then return '{"status":409,"error":"invite_exists"}'; end if;
  else return unavailable;
  end if;

  if exists(select from public.workspace_memberships where workspace_id=ws
      and lower(email)=v_email and status<>'invited') then
    return '{"status":409,"error":"membership_exists"}';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('zentra.invites',0));
  delete from zentra_invites.issues where issued<=now()-interval '1 day';
  destination_key := encode(sha256(convert_to(v_email,'UTF8')),'hex');
  -- For each applicable window, the Nth most recent issue must age out before
  -- another is allowed. All windows must have room, so report the longest wait.
  -- The address windows count across workspaces: they always report one day, so the
  -- wait does not tell an owner when someone else invited that address.
  with ranked as (
    select x.issued + limits.span as clears_at, limits.quota,
      limits.bucket,
      row_number() over (partition by limits.bucket order by x.issued desc) as position
    from zentra_invites.issues x
    cross join lateral (values
      ('install', true, coalesce((p_input->>'daily')::integer,250), interval '1 day'),
      ('owner-day', x.actor=p_actor, 30, interval '1 day'),
      ('owner-hour', x.actor=p_actor, 15, interval '1 hour'),
      ('owner-burst', x.actor=p_actor, 10, interval '15 minutes'),
      ('workspace-day', x.workspace=ws, 50, interval '1 day'),
      ('workspace-hour', x.workspace=ws, 20, interval '1 hour'),
      ('address-day', x.destination=destination_key, 3, interval '1 day'),
      ('address-hour', x.destination=destination_key, 2, interval '1 hour'),
      ('peer-day', x.peer=p_input->>'peer', 100, interval '1 day'),
      ('peer-hour', x.peer=p_input->>'peer', 30, interval '1 hour')
    ) as limits(bucket,applies,quota,span)
    where limits.applies and x.issued>now()-limits.span
  )
  select case when bool_or(bucket like 'address-%') then 86400
      else ceil(extract(epoch from max(clears_at)-now()))::integer end into retry_seconds
    from ranked where position=quota;
  if retry_seconds is not null then
    return jsonb_build_object('status',429,'error','rate_limited','retry_after',retry_seconds);
  end if;
  if p_input->>'ciphertext' is not null then
    select * into settings from public.email_settings where singleton for update;
    select * into service from public.email_services where id=settings.active_service_id;
    if not found then return '{"status":409,"error":"email_unavailable"}'; end if;
    job:=public.queue_email('invite',service.id,service.revision,settings.generation,
      p_input->>'ciphertext',p_actor,now()+interval '7 days',3,(p_input->>'daily')::integer,
      (p_input->>'capacity')::integer);
    if job->>'id' is null then
      return jsonb_build_object('status',429,'error','rate_limited','retry_after',job->'retry_after');
    end if;
  end if;
  insert into zentra_invites.issues(actor,destination,workspace,peer)
    values(p_actor,destination_key,ws,p_input->>'peer');
  perform public.close_email(i.job_id,'cancelled','invite_finished');
  if p_action='create' then
    update public.workspace_email_invites set cancelled_at=now() where id=i.id;
    insert into public.workspace_email_invites(workspace_id,email,creator,digest,job_id,delivery_service)
      values(ws,v_email,p_actor,p_input->>'digest',(job->>'id')::uuid,
        zentra_invites.service_name(service.provider)) returning * into i;
  else
    update public.workspace_email_invites set digest=p_input->>'digest',creator=p_actor,
      delivery_service=zentra_invites.service_name(service.provider),
      generation=generation+1,expires_at=now()+interval '7 days',job_id=(job->>'id')::uuid
      where id=i.id returning * into i;
  end if;
  perform public.audit_record(ws,case when p_action='create' then 'member.invited' else 'member.invite_rotated' end,
    'member',i.id::text,'','{"role":"reviewer"}');
  return zentra_invites.item(i);
exception when unique_violation then
  return '{"status":409,"error":"invite_exists"}';
end;
$$;
revoke all on function public.workspace_invitation(text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.workspace_invitation(text,uuid,jsonb) to service_role;
