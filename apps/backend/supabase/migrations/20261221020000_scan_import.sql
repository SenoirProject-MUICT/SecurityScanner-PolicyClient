create index scan_runs_repository_history_idx
  on public.scan_runs (repository_id, created_at desc, id desc);

create index scan_runs_pr_history_idx
  on public.scan_runs (repository_id, pr_number, created_at desc, id desc)
  where pr_number is not null;

-- Serialize scan imports and PR-head changes on the linked repository.
create function public.update_scan_current(p_repository_id uuid, p_head_sha text, p_workflow_path text)
returns void
language sql
set search_path = ''
as $$
  with candidates as (
    select run.id,
      row_number() over (
        partition by run.head_sha, run.workflow_path, (run.status = 'completed')
        order by run.completed_at desc nulls last, run.provider_run_id desc, run.run_attempt desc
      ) as rank,
      run.status,
      pr.head_sha as pr_head,
      run.head_sha
    from public.scan_runs run
    left join public.merge_requests pr on pr.id = run.merge_request_id
    where run.repository_id = p_repository_id
      and (p_head_sha is null or run.head_sha = p_head_sha)
      and (p_workflow_path is null or run.workflow_path = p_workflow_path)
  ), states as (
    select id, coalesce(pr_head <> head_sha, false) or (status = 'completed' and rank > 1) as superseded
    from candidates
  )
  update public.scan_runs run
  set superseded_at = case when states.superseded then now() end
  from states
  where run.id = states.id and states.superseded <> (run.superseded_at is not null);
$$;

create function public.store_scan_attempt(
  p_run jsonb, p_files jsonb, p_findings jsonb, p_connection_id uuid
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  incoming public.scan_runs;
  existing public.scan_runs;
  stored_id uuid;
begin
  incoming := jsonb_populate_record(
    null::public.scan_runs,
    jsonb_build_object(
      'id', gen_random_uuid(), 'created_at', now(), 'reasons', '[]'::jsonb,
      'severity_counts', '{}'::jsonb, 'category_counts', '{}'::jsonb, 'findings_truncated', false
    ) || p_run
  );

  perform 1
  from public.repositories repo
  join public.repository_connections connection on connection.id = repo.connection_id
  where repo.id = incoming.repository_id
    and repo.workspace_id = incoming.workspace_id
    and repo.connection_id = p_connection_id
    and repo.is_linked and connection.status = 'active'
  for update of repo;
  if not found then
    return;
  end if;

  -- A concurrent mirror refresh may have linked or removed the PR during the import.
  select pr.id into incoming.merge_request_id
  from public.merge_requests pr
  where pr.repository_id = incoming.repository_id and pr.workspace_id = incoming.workspace_id
    and pr.number = incoming.pr_number;

  select * into existing from public.scan_runs
  where repository_id = incoming.repository_id and provider_run_id = incoming.provider_run_id
    and run_attempt = incoming.run_attempt;

  if found then
    if existing.status = 'completed' and (incoming.status <> 'completed'
        or existing.record is not null or incoming.record is null) then
      return;
    end if;
    stored_id := existing.id;
    update public.scan_runs set
      merge_request_id = incoming.merge_request_id, pr_number = incoming.pr_number,
      pr_url = incoming.pr_url, base_sha = incoming.base_sha, check_run_id = incoming.check_run_id,
      source = incoming.source, authority = incoming.authority, advisory_reason = incoming.advisory_reason,
      status = incoming.status, verdict = incoming.verdict, reasons = incoming.reasons,
      severity_counts = incoming.severity_counts, category_counts = incoming.category_counts,
      content_hash = incoming.content_hash, scanner_version = incoming.scanner_version,
      rulepack_version = incoming.rulepack_version, policy_source = incoming.policy_source,
      policy_version = incoming.policy_version, policy_hash = incoming.policy_hash,
      finding_count_total = incoming.finding_count_total, findings_truncated = incoming.findings_truncated,
      record = incoming.record, started_at = incoming.started_at, completed_at = incoming.completed_at,
      ingested_at = incoming.ingested_at
    where id = stored_id;
    delete from public.scan_files where scan_run_id = stored_id;
    delete from public.scan_findings where scan_run_id = stored_id;
  else
    insert into public.scan_runs select incoming.* returning id into stored_id;
  end if;

  insert into public.scan_files (scan_run_id, path, sha256)
  select stored_id, file.path, file.sha256
  from jsonb_to_recordset(p_files) as file(path text, sha256 text);

  insert into public.scan_findings (
    scan_run_id, path, line_start, line_end, rule_id, severity, level, message, evidence, truncated
  )
  select stored_id, f.path, f.line_start, f.line_end, f.rule_id, f.severity,
    f.level, f.message, f.evidence, f.truncated
  from jsonb_populate_recordset(null::public.scan_findings, p_findings) f;

  perform public.update_scan_current(incoming.repository_id, incoming.head_sha, incoming.workflow_path);
end;
$$;

create function public.attach_scans_to_pull_request()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.head_sha is not distinct from new.head_sha then
    return new;
  end if;
  perform 1 from public.repositories where id = new.repository_id for update;
  update public.scan_runs set merge_request_id = new.id
  where repository_id = new.repository_id and workspace_id = new.workspace_id
    and pr_number = new.number and merge_request_id is null;
  perform public.update_scan_current(new.repository_id, null, null);
  return new;
end;
$$;

create trigger merge_requests_attach_scans
after insert or update of head_sha on public.merge_requests
for each row execute function public.attach_scans_to_pull_request();

revoke execute on function public.update_scan_current(uuid, text, text),
  public.store_scan_attempt(jsonb, jsonb, jsonb, uuid), public.attach_scans_to_pull_request()
  from public, anon, authenticated;
grant execute on function public.update_scan_current(uuid, text, text),
  public.store_scan_attempt(jsonb, jsonb, jsonb, uuid), public.attach_scans_to_pull_request()
  to service_role;
