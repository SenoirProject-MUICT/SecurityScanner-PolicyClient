alter table public.repository_scanner_settings
  alter column check_name drop default,
  add column detected_check_name text,
  add column detection_started_at timestamptz,
  add column detection_snapshot jsonb not null default '{}'::jsonb;

create table public.repository_scanner_trust_events (
  id bigint generated always as identity primary key,
  repository_id uuid not null references public.repository_scanner_settings(repository_id) on delete cascade,
  enabled boolean not null,
  changed_by uuid,
  changed_by_name text,
  changed_at timestamptz not null default clock_timestamp()
);

create index repository_scanner_trust_events_history_idx
  on public.repository_scanner_trust_events (repository_id, id desc);

alter table public.repository_scanner_trust_events enable row level security;
revoke all on public.repository_scanner_trust_events from public, anon, authenticated;
grant select on public.repository_scanner_trust_events to authenticated, service_role;

create policy "Workspace members can read scanner trust changes"
  on public.repository_scanner_trust_events for select to authenticated
  using (exists (
    select 1 from public.repositories repo
    where repo.id = repository_scanner_trust_events.repository_id
  ));

create function public.record_scanner_settings_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
begin
  if new.trust_default_branch_only is distinct from
    (case when tg_op = 'INSERT' then true else old.trust_default_branch_only end)
  then
    insert into public.repository_scanner_trust_events
      (repository_id, enabled, changed_by, changed_by_name)
    values (new.repository_id, new.trust_default_branch_only, actor,
      (select display_name from public.profiles where id = actor));
  end if;
  if tg_op = 'UPDATE' and (
    new.workflow_path_override is distinct from old.workflow_path_override
    or new.check_name is distinct from old.check_name
    or new.artifact_name is distinct from old.artifact_name
  ) then
    new.last_checked_at := null;
    new.detection_started_at := null;
    new.detected_workflow_path := null;
    new.detected_check_name := null;
    new.detection_snapshot := '{}'::jsonb;
    new.detected_status := 'not_set_up';
    new.problem_code := null;
    new.status_problems := '{}'::jsonb;
  end if;
  return new;
end;
$$;

-- An inserted row must exist before the audit row can reference it.
create trigger audit_inserted_scanner_settings
  after insert on public.repository_scanner_settings
  for each row execute function public.record_scanner_settings_change();
create trigger audit_updated_scanner_settings
  before update of trust_default_branch_only, workflow_path_override, check_name, artifact_name
  on public.repository_scanner_settings
  for each row execute function public.record_scanner_settings_change();
revoke all on function public.record_scanner_settings_change() from public, anon, authenticated;

alter table public.scan_runs
  add column trust_changed_by_name text,
  add column trust_changed_at timestamptz;

create function public.apply_scan_trust_setting()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  trust_enabled boolean;
begin
  -- A pending or retried attempt keeps its original trust-off attribution after re-enabling.
  if tg_op = 'UPDATE' and old.advisory_reason = 'trust_off' then
    new.authority := 'advisory';
    new.advisory_reason := 'trust_off';
    new.is_current_trusted := false;
    return new;
  end if;

  -- Serialize with settings writes so a run imported while the switch is off stays advisory.
  select trust_default_branch_only into trust_enabled from public.repository_scanner_settings
    where repository_id = new.repository_id for share;
  if trust_enabled = false and new.authority = 'trusted' then
    new.authority := 'advisory';
    new.advisory_reason := 'trust_off';
    new.is_current_trusted := false;
  end if;
  if new.advisory_reason = 'trust_off' then
    select changed_by_name, changed_at into new.trust_changed_by_name, new.trust_changed_at
      from public.repository_scanner_trust_events
      where repository_id = new.repository_id and not enabled
      order by id desc limit 1;
  else
    new.trust_changed_by_name := null;
    new.trust_changed_at := null;
  end if;
  return new;
end;
$$;

create trigger apply_scan_trust_setting
  before insert or update of authority, advisory_reason on public.scan_runs
  for each row execute function public.apply_scan_trust_setting();
revoke all on function public.apply_scan_trust_setting() from public, anon, authenticated;

create function public.claim_scanner_detection(
  p_repository_id uuid, p_workspace_id uuid, p_connection_id uuid, p_webhook boolean
)
returns timestamptz
language plpgsql
set search_path = ''
as $$
declare
  claimed_at timestamptz;
begin
  -- B2 already locks this row during transfers and imports.
  perform 1 from public.repositories
    where id = p_repository_id and workspace_id = p_workspace_id
      and connection_id = p_connection_id and is_linked
    for update;
  if not found then
    return null;
  end if;
  insert into public.repository_scanner_settings (repository_id)
    values (p_repository_id) on conflict do nothing;
  update public.repository_scanner_settings
    set detection_started_at = clock_timestamp()
    where repository_id = p_repository_id
      and (detection_started_at is null or detection_started_at < now() - interval '2 minutes')
      and (last_checked_at is null or last_checked_at <
        now() - case when p_webhook then interval '10 seconds' else interval '1 minute' end)
    returning detection_started_at into claimed_at;
  return claimed_at;
end;
$$;

revoke all on function public.claim_scanner_detection(uuid, uuid, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.claim_scanner_detection(uuid, uuid, uuid, boolean) to service_role;

create index scan_runs_scanner_status_idx
  on public.scan_runs (repository_id, workflow_path, completed_at desc nulls last, id desc)
  where authority = 'trusted' and status = 'completed';

create table public.repository_scanner_connection_probes (
  repository_id uuid primary key references public.repository_scanner_settings(repository_id) on delete cascade,
  started_at timestamptz,
  running boolean not null default false,
  result jsonb
);

alter table public.repository_scanner_connection_probes enable row level security;
revoke all on public.repository_scanner_connection_probes from public, anon, authenticated;
grant select, insert, update on public.repository_scanner_connection_probes to service_role;

create function public.claim_scanner_connection_probe(
  p_repository_id uuid, p_workspace_id uuid, p_connection_id uuid
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  probe public.repository_scanner_connection_probes;
  checked_at timestamptz;
  retry_at timestamptz;
begin
  -- Lock in the same order as detection and repository transfer.
  perform 1
    from public.repositories repo
    join public.repository_connections connection on connection.id = repo.connection_id
    where repo.id = p_repository_id and repo.workspace_id = p_workspace_id
      and repo.connection_id = p_connection_id and repo.is_linked and connection.status = 'active'
    for update of repo;
  if not found then
    return null;
  end if;
  insert into public.repository_scanner_settings (repository_id)
    values (p_repository_id) on conflict do nothing;

  insert into public.repository_scanner_connection_probes (repository_id)
    values (p_repository_id) on conflict do nothing;
  select * into probe from public.repository_scanner_connection_probes
    where repository_id = p_repository_id for update;
  checked_at := clock_timestamp();
  -- Keep one probe in flight, with expiry if its worker exits before releasing the claim.
  retry_at := probe.started_at +
    case when probe.running then interval '2 minutes' else interval '1 minute' end;
  if retry_at > checked_at then
    return jsonb_build_object(
      'retry_after', ceil(extract(epoch from retry_at - checked_at))::integer,
      'result', probe.result
    );
  end if;

  update public.repository_scanner_connection_probes
    set started_at = checked_at, running = true
    where repository_id = p_repository_id;
  return jsonb_build_object('claimed_at', checked_at);
end;
$$;

revoke all on function public.claim_scanner_connection_probe(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_scanner_connection_probe(uuid, uuid, uuid) to service_role;
