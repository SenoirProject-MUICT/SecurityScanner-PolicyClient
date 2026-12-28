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

-- The Overview's waiting invitations are now the open links. Only that query differs
-- from 20270115000000.
create or replace function public.overview_now(
  p_workspace_id uuid,
  p_include_reviews boolean default false,
  p_include_admin_items boolean default false,
  p_include_invites boolean default false,
  p_today date default current_date
)
returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_workspace_created_at timestamptz;
  v_reviews_waiting jsonb;
  v_repositories jsonb;
  v_blocked_prs jsonb;
  v_failed_prs jsonb;
  v_policies_to_approve jsonb;
  v_policies_ending jsonb;
  v_policies_draft jsonb;
  v_pending_invites jsonb;
begin
  select w.created_at
  into v_workspace_created_at
  from public.workspaces as w
  where w.id = p_workspace_id;

  if v_workspace_created_at is null then
    return null;
  end if;

  if p_include_reviews then
    with open_reviews as (
      select
        r.id,
        r.repository_id,
        repo.name as repository_name,
        r.pr_number,
        coalesce(pr.title, r.pr_title) as pr_title,
        r.suggested_severity,
        r.created_at
      from public.scan_reviews as r
      join public.repositories as repo
        on repo.id = r.repository_id
        and repo.workspace_id = p_workspace_id
      left join public.merge_requests as pr
        on pr.repository_id = r.repository_id
        and pr.workspace_id = p_workspace_id
        and pr.number = r.pr_number
      where r.workspace_id = p_workspace_id
        and r.superseded_at is null
        and r.decision is null
        and repo.connection_id is not null
        and repo.is_linked
    ),
    oldest as (
      select id, repository_id, repository_name, pr_number, pr_title,
        suggested_severity, created_at as started_at
      from open_reviews
      order by created_at asc, id asc
      limit 1
    )
    select jsonb_build_object(
      'total', count(*),
      'oldest_started_at', min(created_at),
      'buckets', jsonb_build_object(
        'under_1_day', count(*) filter (where v_now - created_at < interval '1 day'),
        'days_1_to_2', count(*) filter (
          where v_now - created_at >= interval '1 day'
            and v_now - created_at < interval '3 days'
        ),
        'days_3_to_6', count(*) filter (
          where v_now - created_at >= interval '3 days'
            and v_now - created_at < interval '7 days'
        ),
        'days_7_or_more', count(*) filter (where v_now - created_at >= interval '7 days')
      ),
      'sample', (select to_jsonb(oldest) from oldest)
    )
    into v_reviews_waiting
    from open_reviews;
  end if;

  with linked_repos as (
    select
      repo.id,
      repo.owner,
      repo.name,
      repo.full_name,
      repo.html_url,
      repo.default_branch,
      conn.status as connection_status,
      coalesce(s.detection_snapshot, '{}'::jsonb) as detection_snapshot,
      s.detected_workflow_path,
      coalesce(s.trust_default_branch_only, true) as trust_default_branch_only,
      s.setup_pr_url,
      s.detection_snapshot ->> 'workflow_path' as snapshot_workflow_path,
      s.detection_snapshot ->> 'pinned_sha' as snapshot_pinned_sha
    from public.repositories as repo
    join public.repository_connections as conn
      on conn.id = repo.connection_id
      and conn.workspace_id = p_workspace_id
    left join public.repository_scanner_settings as s
      on s.repository_id = repo.id
    where repo.workspace_id = p_workspace_id
      and repo.is_linked
      and repo.connection_id is not null
  ),
  open_pr_latest_scans as (
    select distinct on (pr.id)
      pr.id as merge_request_id,
      pr.repository_id,
      repo.name as repository_name,
      pr.number as pr_number,
      pr.title as pr_title,
      run.id as scan_run_id,
      run.verdict,
      run.severity_counts,
      run.completed_at
    from public.merge_requests as pr
    join linked_repos as repo on repo.id = pr.repository_id
    join public.scan_runs as run
      on run.repository_id = pr.repository_id
      and run.workspace_id = p_workspace_id
      and run.head_sha = pr.head_sha
      and run.is_current_trusted
      and run.authority = 'trusted'
      and run.status = 'completed'
    where pr.workspace_id = p_workspace_id
      and pr.state = 'open'
    order by pr.id, run.completed_at desc nulls last, run.provider_run_id desc,
      run.run_attempt desc, run.id desc
  ),
  repo_findings as (
    select
      repository_id,
      jsonb_build_object(
        'critical', coalesce(sum(
          case when jsonb_typeof(severity_counts -> 'critical') = 'number'
            then (severity_counts ->> 'critical')::int else 0 end
        ), 0),
        'high', coalesce(sum(
          case when jsonb_typeof(severity_counts -> 'high') = 'number'
            then (severity_counts ->> 'high')::int else 0 end
        ), 0),
        'medium', coalesce(sum(
          case when jsonb_typeof(severity_counts -> 'medium') = 'number'
            then (severity_counts ->> 'medium')::int else 0 end
        ), 0),
        'low', coalesce(sum(
          case when jsonb_typeof(severity_counts -> 'low') = 'number'
            then (severity_counts ->> 'low')::int else 0 end
        ), 0),
        'info', coalesce(sum(
          case when jsonb_typeof(severity_counts -> 'info') = 'number'
            then (severity_counts ->> 'info')::int else 0 end
        ), 0)
      ) as findings
    from open_pr_latest_scans
    group by repository_id
  )
  select
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', repo.id,
          'owner', repo.owner,
          'name', repo.name,
          'full_name', repo.full_name,
          'html_url', repo.html_url,
          'default_branch', repo.default_branch,
          'connection_status', repo.connection_status,
          'settings', jsonb_build_object(
            'detection_snapshot', repo.detection_snapshot,
            'detected_workflow_path', repo.detected_workflow_path,
            'trust_default_branch_only', repo.trust_default_branch_only,
            'setup_pr_url', repo.setup_pr_url
          ),
          'scanner_version', (
            select sv.version
            from public.scanner_versions as sv
            where repo.snapshot_pinned_sha is not null
              and sv.pinned_sha = repo.snapshot_pinned_sha
            order by sv.is_default desc, sv.created_at desc
            limit 1
          ),
          'last_run', lr.run_json,
          'has_unscanned_skill', coalesce(lr.has_sc006, false),
          'has_branch_only_run', exists (
            select 1
            from public.scan_runs as sr
            where sr.repository_id = repo.id
              and sr.workspace_id = p_workspace_id
              and sr.advisory_reason = 'workflow_only_on_branch'
          ),
          'has_any_trusted_scan', exists (
            select 1
            from public.scan_runs as sr
            where sr.repository_id = repo.id
              and sr.workspace_id = p_workspace_id
              and sr.authority = 'trusted'
              and sr.status = 'completed'
          ),
          'open_pr_findings', rf.findings
        )
        order by lower(repo.full_name), repo.id
      )
      from linked_repos as repo
      left join repo_findings as rf on rf.repository_id = repo.id
      left join lateral (
        select
          jsonb_build_object(
            'id', sr.id,
            'provider_run_id', sr.provider_run_id,
            'run_attempt', sr.run_attempt,
            'completed_at', sr.completed_at,
            'verdict', sr.verdict,
            'is_current_trusted', sr.is_current_trusted,
            'reasons', sr.reasons,
            'analyzers', sr.record -> 'analyzers',
            'record_verdict', sr.record ->> 'verdict'
          ) as run_json,
          exists (
            select 1
            from public.scan_findings as f
            where f.scan_run_id = sr.id
              and f.rule_id = 'SC-006'
          ) as has_sc006
        from public.scan_runs as sr
        where repo.snapshot_workflow_path is not null
          and repo.trust_default_branch_only
          and sr.repository_id = repo.id
          and sr.workspace_id = p_workspace_id
          and sr.workflow_path = repo.snapshot_workflow_path
          and sr.status = 'completed'
          and sr.authority = 'trusted'
        order by sr.completed_at desc nulls last, sr.id desc
        limit 1
      ) as lr on true
    ), '[]'::jsonb),
    jsonb_build_object(
      'count', (select count(*) from open_pr_latest_scans where verdict = 'block'),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'merge_request_id', b.merge_request_id,
          'scan_run_id', b.scan_run_id,
          'repository_id', b.repository_id,
          'repository_name', b.repository_name,
          'pr_number', b.pr_number,
          'pr_title', b.pr_title
        ))
        from (
          select * from open_pr_latest_scans
          where verdict = 'block'
          order by completed_at desc nulls last, pr_number desc
          limit 2
        ) as b
      ), '[]'::jsonb)
    ),
    jsonb_build_object(
      'count', (select count(*) from open_pr_latest_scans where verdict = 'error'),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'merge_request_id', f.merge_request_id,
          'scan_run_id', f.scan_run_id,
          'repository_id', f.repository_id,
          'repository_name', f.repository_name,
          'pr_number', f.pr_number,
          'pr_title', f.pr_title
        ))
        from (
          select * from open_pr_latest_scans
          where verdict = 'error'
          order by completed_at desc nulls last, pr_number desc
          limit 2
        ) as f
      ), '[]'::jsonb)
    )
  into v_repositories, v_blocked_prs, v_failed_prs;

  if p_include_admin_items then
    with pending as (
      select id, name, coalesce(submitted_at, updated_at, created_at) as submitted_at
      from public.policies
      where workspace_id = p_workspace_id
        and status = 'pending'
    )
    select jsonb_build_object(
      'count', count(*),
      'oldest_submitted_at', min(submitted_at),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', p.id,
          'name', p.name,
          'submitted_at', p.submitted_at
        ))
        from (
          select * from pending
          order by submitted_at asc, id asc
          limit 2
        ) as p
      ), '[]'::jsonb)
    )
    into v_policies_to_approve
    from pending;

    with drafts as (
      select id, name, updated_at
      from public.policies
      where workspace_id = p_workspace_id
        and status = 'draft'
    )
    select jsonb_build_object(
      'count', count(*),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', p.id,
          'name', p.name,
          'updated_at', p.updated_at
        ))
        from (
          select * from drafts
          order by updated_at desc, lower(name), id
          limit 2
        ) as p
      ), '[]'::jsonb)
    )
    into v_policies_draft
    from drafts;
  end if;

  with ending as (
    select id, name, effective_until
    from public.policies
    where workspace_id = p_workspace_id
      and status = 'active'
      and effective_until is not null
      and effective_until between p_today and (p_today + 6)
      and (effective_from is null or effective_from <= p_today)
  )
  select jsonb_build_object(
    'count', count(*),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'effective_until', p.effective_until
      ))
      from (
        select * from ending
        order by effective_until asc, lower(name), id
        limit 2
      ) as p
    ), '[]'::jsonb)
  )
  into v_policies_ending
  from ending;

  if p_include_invites then
    with links as (
      select id, email, created_at
      from public.workspace_email_invites
      where workspace_id = p_workspace_id
        and cancelled_at is null
        and consumed_at is null
        and expires_at > now()
    ), invites as (
      select id, email, created_at from links
      union all
      -- Invitations from before personal links stay until the owner acts on them.
      select old.id, old.email, old.created_at
      from public.workspace_memberships as old
      where old.workspace_id = p_workspace_id
        and old.status = 'invited'
        and not exists (select 1 from links where links.email = lower(btrim(old.email)))
    )
    select jsonb_build_object(
      'count', count(*),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', i.id,
          'email', i.email,
          'created_at', i.created_at
        ))
        from (
          select * from invites
          order by created_at asc, id asc
          limit 2
        ) as i
      ), '[]'::jsonb)
    )
    into v_pending_invites
    from invites;
  end if;

  return jsonb_build_object(
    'workspace_created_at', v_workspace_created_at,
    'reviews_waiting', v_reviews_waiting,
    'repositories', v_repositories,
    'blocked_prs', v_blocked_prs,
    'failed_prs', v_failed_prs,
    'policies_to_approve', v_policies_to_approve,
    'policies_ending', v_policies_ending,
    'policies_draft', v_policies_draft,
    'pending_invites', v_pending_invites
  );
end;
$$;
