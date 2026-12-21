-- Training data capture (plan B6a).
--
-- A completed or edited security review becomes one training sample per review. The sample is a
-- snapshot: it copies what it needs from the review, the scan and the repository, and has NO foreign
-- key to any of them. Reviews and review events are deleted with their repository (cascade), and
-- samples must outlive that.

create table public.training_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  -- null = keep file text forever (the default; a workspace without a row behaves the same).
  retention_days integer check (retention_days in (30, 90, 365)),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table public.training_retention_changes (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  previous_days integer,
  new_days integer,
  created_at timestamptz not null default now()
);
create index training_retention_changes_workspace_idx
  on public.training_retention_changes (workspace_id, id);

create table public.training_samples (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  -- Identities copied from the review, its scan and its repository. Deliberately not foreign keys.
  review_id uuid not null,
  repository_id uuid not null,
  repository_full_name text not null,
  pr_number integer,
  pr_url text,
  head_sha text not null check (head_sha ~ '^[0-9a-f]{40}$'),
  workflow_path text not null,
  scan_run_id uuid not null,
  scanner_output jsonb not null check (jsonb_typeof(scanner_output) = 'object'),
  decision text not null check (decision in ('safe', 'risky')),
  risk_type_keys text[] not null,
  risk_type_version integer not null check (risk_type_version > 0),
  severity text not null check (severity in ('info', 'low', 'medium', 'high', 'critical')),
  reason text not null check (char_length(reason) between 1 and 4000),
  revision integer not null check (revision > 0),
  reviewer_id uuid references auth.users(id) on delete set null,
  decided_at timestamptz not null,
  disagreement text[] not null default '{}'
    check (disagreement <@ array['scanner-too-cautious', 'scanner-missed', 'severity-differs']),
  complete boolean not null default false,
  incomplete_reason text check (
    incomplete_reason in ('pending', 'mismatch', 'missing', 'too_large', 'not_text',
      'skipped_limit', 'unavailable', 'purged', 'no_files')
  ),
  excluded boolean not null default false,
  excluded_by uuid references auth.users(id) on delete set null,
  excluded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, review_id),
  unique (id, workspace_id),
  check (complete = (incomplete_reason is null)),
  check (excluded or (excluded_by is null and excluded_at is null))
);

create index training_samples_workspace_created_idx
  on public.training_samples (workspace_id, created_at desc, id desc);

create table public.training_sample_files (
  id uuid primary key default gen_random_uuid(),
  sample_id uuid not null,
  workspace_id uuid not null,
  path text not null check (path <> ''),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (
    status in ('pending', 'stored', 'mismatch', 'missing', 'too_large', 'not_text',
      'skipped_limit', 'unavailable', 'purged', 'withheld')
  ),
  detail text check (char_length(detail) <= 200),
  -- Only ever text whose SHA-256 matched the scan's audit record. Deleted at retention expiry.
  text text check (octet_length(text) <= 1048576),
  captured_at timestamptz,
  purged_at timestamptz,
  unique (sample_id, path),
  foreign key (sample_id, workspace_id)
    references public.training_samples (id, workspace_id) on delete cascade,
  check ((status = 'stored') = (text is not null))
);

create index training_sample_files_stored_idx on public.training_sample_files (sample_id)
  where text is not null;

-- History of a sample: its capture, each edit of the review, exclusion changes and text purges.
create table public.training_sample_events (
  id bigint generated always as identity primary key,
  sample_id uuid not null,
  workspace_id uuid not null,
  kind text not null check (kind in ('captured', 'edited', 'excluded', 'included', 'text_purged')),
  revision integer,
  -- The review event this came from. Unique, so applying an event twice is a no-op.
  source_event_id bigint,
  actor_id uuid references auth.users(id) on delete set null,
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now(),
  foreign key (sample_id, workspace_id)
    references public.training_samples (id, workspace_id) on delete cascade
);

create index training_sample_events_sample_idx on public.training_sample_events (sample_id, id);
create unique index training_sample_events_source_idx
  on public.training_sample_events (source_event_id) where source_event_id is not null;

-- One row per sample that still has files to fetch. Claimed with a lease, deleted when finished.
create table public.training_capture_jobs (
  sample_id uuid primary key references public.training_samples(id) on delete cascade,
  workspace_id uuid not null,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  last_error text check (char_length(last_error) <= 200),
  created_at timestamptz not null default now()
);

create index training_capture_jobs_due_idx on public.training_capture_jobs (next_attempt_at);

alter table public.training_settings enable row level security;
alter table public.training_retention_changes enable row level security;
alter table public.training_samples enable row level security;
alter table public.training_sample_files enable row level security;
alter table public.training_sample_events enable row level security;
alter table public.training_capture_jobs enable row level security;

revoke all on public.training_settings, public.training_retention_changes, public.training_samples,
  public.training_sample_files, public.training_sample_events, public.training_capture_jobs
  from public, anon, authenticated, service_role;
grant select on public.training_settings, public.training_retention_changes,
  public.training_samples, public.training_sample_files, public.training_sample_events
  to authenticated;
grant select, insert, update, delete on public.training_settings,
  public.training_retention_changes, public.training_samples, public.training_sample_files,
  public.training_sample_events, public.training_capture_jobs to service_role;

-- File text is sensitive: only security admins and owners may read any of it.
create policy training_settings_read on public.training_settings
  for select to authenticated using (public.can_review_scans(workspace_id));
create policy training_retention_changes_read on public.training_retention_changes
  for select to authenticated using (public.can_review_scans(workspace_id));
create policy training_samples_read on public.training_samples
  for select to authenticated using (public.can_review_scans(workspace_id));
create policy training_sample_files_read on public.training_sample_files
  for select to authenticated using (public.can_review_scans(workspace_id));
create policy training_sample_events_read on public.training_sample_events
  for select to authenticated using (public.can_review_scans(workspace_id));

-- Where the scanner and the reviewer disagree. The scanner "reported" the risk types that have a
-- finding count in its category counts (category names are risk type keys).
create function public.training_disagreement(
  p_output jsonb, p_decision text, p_keys text[], p_severity text
)
returns text[]
language plpgsql immutable
set search_path = ''
as $$
declare
  result text[] := '{}';
  scanner_severity text;
begin
  if p_decision = 'safe' and p_output ->> 'verdict' in ('review', 'block') then
    result := array_append(result, 'scanner-too-cautious');
  end if;

  if p_decision = 'risky' and exists (
    select 1 from unnest(p_keys) as chosen(key)
    where not coalesce(
      jsonb_typeof(p_output -> 'category_counts' -> chosen.key) = 'number'
      and (p_output -> 'category_counts' -> chosen.key) > '0'::jsonb,
      false
    )
  ) then
    result := array_append(result, 'scanner-missed');
  end if;

  select level into scanner_severity
  from unnest(array['critical', 'high', 'medium', 'low', 'info']) with ordinality as severity(level, rank)
  where jsonb_typeof(p_output -> 'severity_counts' -> level) = 'number'
    and (p_output -> 'severity_counts' -> level) > '0'::jsonb
  order by rank limit 1;
  if scanner_severity is not null and scanner_severity <> p_severity then
    result := array_append(result, 'severity-differs');
  end if;
  return result;
end;
$$;

-- Marks a sample complete only when every file's verified text is stored. When the capture has
-- ended (nothing pending) and some file failed for good, the sample is incomplete and holds no
-- text at all: text that verified is withheld too.
create function public.refresh_training_sample_completeness(p_sample_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  missing text;
begin
  if not exists (
    select 1 from public.training_sample_files where sample_id = p_sample_id and status = 'pending'
  ) and exists (
    select 1 from public.training_sample_files
    where sample_id = p_sample_id
      and status in ('mismatch', 'missing', 'too_large', 'not_text', 'skipped_limit', 'unavailable')
  ) then
    update public.training_sample_files set text = null, status = 'withheld', detail = null
    where sample_id = p_sample_id and status = 'stored';
  end if;

  select status into missing
  from public.training_sample_files
  where sample_id = p_sample_id and status not in ('stored', 'withheld')
  order by array_position(
    array['pending', 'mismatch', 'missing', 'too_large', 'not_text', 'skipped_limit',
      'unavailable', 'purged'], status)
  limit 1;
  if missing is null and not exists (
    select 1 from public.training_sample_files where sample_id = p_sample_id
  ) then
    missing := 'no_files';
  end if;
  update public.training_samples set incomplete_reason = missing, complete = missing is null,
    updated_at = now()
  where id = p_sample_id and (incomplete_reason, complete) is distinct from (missing, missing is null);
end;
$$;

-- Applies one `completed` or `edited` review event to the review's sample. Safe to repeat: events
-- are applied once, and only newer revisions change a sample.
create function public.capture_training_sample(p_event_id bigint)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  ev public.scan_review_events;
  review public.scan_reviews;
  run public.scan_runs;
  sample public.training_samples;
  new_revision integer;
  output jsonb;
  labels jsonb;
  disagree text[];
  repo_name text;
  known boolean;
begin
  select * into ev from public.scan_review_events
  where id = p_event_id and kind in ('completed', 'edited');
  if not found then
    return null;
  end if;
  new_revision := (ev.details ->> 'revision')::integer;

  perform pg_advisory_xact_lock(hashtextextended('training-sample:' || ev.review_id::text, 0));
  select * into sample from public.training_samples
  where workspace_id = ev.workspace_id and review_id = ev.review_id for update;
  known := found;
  if known and sample.revision >= new_revision then
    return sample.id;
  end if;

  labels := jsonb_build_object(
    'decision', ev.details -> 'decision', 'risk_type_keys', ev.details -> 'risk_type_keys',
    'severity', ev.details -> 'severity', 'reason', ev.details -> 'reason',
    'risk_type_version', ev.details -> 'risk_type_version');

  if known then
    disagree := public.training_disagreement(
      sample.scanner_output, ev.details ->> 'decision',
      array(select jsonb_array_elements_text(ev.details -> 'risk_type_keys')),
      ev.details ->> 'severity');
    update public.training_samples set
      decision = ev.details ->> 'decision',
      risk_type_keys = array(select jsonb_array_elements_text(ev.details -> 'risk_type_keys')),
      risk_type_version = (ev.details ->> 'risk_type_version')::integer,
      severity = ev.details ->> 'severity', reason = ev.details ->> 'reason',
      revision = new_revision, reviewer_id = ev.actor_id, decided_at = ev.created_at,
      disagreement = disagree, updated_at = now()
    where id = sample.id;
    insert into public.training_sample_events
      (sample_id, workspace_id, kind, revision, source_event_id, actor_id, details)
    values (sample.id, sample.workspace_id, 'edited', new_revision, ev.id, ev.actor_id,
      labels || jsonb_build_object('disagreement', to_jsonb(disagree)))
    on conflict (source_event_id) where source_event_id is not null do nothing;
    return sample.id;
  end if;

  select * into review from public.scan_reviews
  where id = ev.review_id and workspace_id = ev.workspace_id;
  -- Only evidence from a trusted scan becomes training data.
  select * into run from public.scan_runs
  where id = ev.scan_run_id and workspace_id = ev.workspace_id
    and authority = 'trusted' and status = 'completed';
  if review.id is null or run.id is null then
    return null;
  end if;
  select full_name into repo_name from public.repositories
  where id = run.repository_id and workspace_id = run.workspace_id;

  output := jsonb_build_object(
    'verdict', run.verdict, 'reasons', to_jsonb(run.reasons),
    'severity_counts', run.severity_counts, 'category_counts', run.category_counts,
    'scanner_version', run.scanner_version, 'rulepack_version', run.rulepack_version,
    'policy_source', run.policy_source, 'policy_version', run.policy_version,
    'policy_hash', run.policy_hash, 'content_hash', run.content_hash,
    'finding_count_total', run.finding_count_total,
    'findings_truncated', run.findings_truncated or (
      select count(*) > 1000 from public.scan_findings where scan_run_id = run.id),
    'completed_at', run.completed_at,
    'findings', coalesce((
      select jsonb_agg(to_jsonb(finding) order by finding.path, finding.line_start, finding.rule_id)
      from (
        select path, line_start, line_end, rule_id, severity, level, message, evidence, truncated
        from public.scan_findings where scan_run_id = run.id
        order by path, line_start, rule_id limit 1000
      ) as finding
    ), '[]'::jsonb));

  disagree := public.training_disagreement(
    output, ev.details ->> 'decision',
    array(select jsonb_array_elements_text(ev.details -> 'risk_type_keys')),
    ev.details ->> 'severity');

  insert into public.training_samples (
    workspace_id, review_id, repository_id, repository_full_name, pr_number, pr_url, head_sha,
    workflow_path, scan_run_id, scanner_output, decision, risk_type_keys, risk_type_version,
    severity, reason, revision, reviewer_id, decided_at, disagreement, incomplete_reason
  )
  values (
    ev.workspace_id, ev.review_id, run.repository_id, coalesce(repo_name, 'unknown'),
    run.pr_number, run.pr_url, run.head_sha, run.workflow_path, run.id, output,
    ev.details ->> 'decision',
    array(select jsonb_array_elements_text(ev.details -> 'risk_type_keys')),
    (ev.details ->> 'risk_type_version')::integer, ev.details ->> 'severity',
    ev.details ->> 'reason', new_revision, ev.actor_id, ev.created_at, disagree, 'pending'
  )
  returning * into sample;

  insert into public.training_sample_files (sample_id, workspace_id, path, sha256, status)
  select sample.id, sample.workspace_id, file.path, file.sha256,
    -- A scan with more than 200 files is too big to capture: no file of it gets text.
    case when file.total <= 200 then 'pending' else 'skipped_limit' end
  from (
    select path, sha256, count(*) over () as total
    from public.scan_files where scan_run_id = run.id
  ) as file;

  insert into public.training_sample_events
    (sample_id, workspace_id, kind, revision, source_event_id, actor_id, details)
  values (sample.id, sample.workspace_id, 'captured', new_revision, ev.id, ev.actor_id,
    labels || jsonb_build_object('disagreement', to_jsonb(disagree)));

  perform public.refresh_training_sample_completeness(sample.id);
  if exists (
    select 1 from public.training_sample_files where sample_id = sample.id and status = 'pending'
  ) then
    insert into public.training_capture_jobs (sample_id, workspace_id)
    values (sample.id, sample.workspace_id)
    on conflict (sample_id) do nothing;
  end if;
  return sample.id;
end;
$$;

create function public.capture_training_sample_from_review_event()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform public.capture_training_sample(new.id);
  return null;
end;
$$;

create trigger scan_review_events_capture_training
after insert on public.scan_review_events
for each row when (new.kind in ('completed', 'edited'))
execute function public.capture_training_sample_from_review_event();

-- Reviews finished before this migration.
do $$
declare
  event_id bigint;
begin
  for event_id in
    select id from public.scan_review_events where kind in ('completed', 'edited') order by id
  loop
    perform public.capture_training_sample(event_id);
  end loop;
end;
$$;

create function public.claim_training_capture_jobs(
  p_limit integer, p_lease_seconds integer, p_workspace_id uuid default null
)
returns table (sample_id uuid, workspace_id uuid, attempts integer, lease_token uuid)
language plpgsql security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select job.sample_id from public.training_capture_jobs as job
    where job.next_attempt_at <= now() and (job.lease_until is null or job.lease_until <= now())
      and (p_workspace_id is null or job.workspace_id = p_workspace_id)
    order by job.next_attempt_at, job.created_at
    limit greatest(1, least(coalesce(p_limit, 10), 100))
    for update skip locked
  )
  update public.training_capture_jobs as job set
    attempts = job.attempts + 1,
    lease_until = now() + make_interval(secs => greatest(10, least(coalesce(p_lease_seconds, 300), 3600))),
    lease_token = gen_random_uuid()
  from due where job.sample_id = due.sample_id
  returning job.sample_id, job.workspace_id, job.attempts, job.lease_token;
end;
$$;

-- Releases a claimed job: p_retry_seconds null finishes it, otherwise it is retried later.
-- p_refund gives the attempt back, for a pause that was not the job's failure.
create function public.finish_training_capture_job(
  p_sample_id uuid, p_lease_token uuid, p_retry_seconds integer, p_error text,
  p_refund boolean default false
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_retry_seconds is null then
    delete from public.training_capture_jobs
    where sample_id = p_sample_id and lease_token = p_lease_token;
  else
    update public.training_capture_jobs set
      attempts = case when p_refund then greatest(0, attempts - 1) else attempts end,
      next_attempt_at = now() + make_interval(secs => greatest(0, least(p_retry_seconds, 86400))),
      lease_until = null, lease_token = null, last_error = left(p_error, 200)
    where sample_id = p_sample_id and lease_token = p_lease_token;
  end if;
  return found;
end;
$$;

-- Stores the outcome for one file of a claimed sample. Text is accepted only when its SHA-256
-- matches the hash recorded in the scan, so unverified text can never be stored.
create function public.store_training_sample_file(
  p_sample_id uuid, p_lease_token uuid, p_path text, p_status text, p_text text, p_detail text
)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  file public.training_sample_files;
  outcome text := p_status;
  kept text;
begin
  if not exists (
    select 1 from public.training_capture_jobs
    where sample_id = p_sample_id and lease_token = p_lease_token
  ) then
    return null;
  end if;
  if p_status not in ('stored', 'mismatch', 'missing', 'too_large', 'not_text', 'unavailable') then
    raise exception 'Unsupported file outcome.' using errcode = 'PT422';
  end if;

  select * into file from public.training_sample_files
  where sample_id = p_sample_id and path = p_path and status = 'pending' for update;
  if not found then
    return null;
  end if;

  if p_status = 'stored' then
    if p_text is null then
      outcome := 'not_text';
    elsif octet_length(p_text) > 1048576 then
      outcome := 'too_large';
    elsif encode(sha256(convert_to(p_text, 'UTF8')), 'hex') <> file.sha256 then
      outcome := 'mismatch';
    else
      kept := p_text;
    end if;
  end if;

  update public.training_sample_files set status = outcome, text = kept,
    detail = left(p_detail, 200), captured_at = now()
  where id = file.id;
  perform public.refresh_training_sample_completeness(p_sample_id);
  return outcome;
end;
$$;

-- Gives up on the files of a claimed sample that are still pending, and ends the job.
create function public.abandon_training_capture(
  p_sample_id uuid, p_lease_token uuid, p_detail text
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.training_capture_jobs
    where sample_id = p_sample_id and lease_token = p_lease_token
  ) then
    return false;
  end if;
  update public.training_sample_files set status = 'unavailable', detail = left(p_detail, 200),
    captured_at = now()
  where sample_id = p_sample_id and status = 'pending';
  perform public.refresh_training_sample_completeness(p_sample_id);
  delete from public.training_capture_jobs
  where sample_id = p_sample_id and lease_token = p_lease_token;
  return true;
end;
$$;

-- Deletes file text older than the workspace's retention limit. Labels, scanner output and history
-- stay; the sample is marked incomplete.
create function public.purge_expired_training_text(p_limit integer)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  purged integer;
  touched uuid[];
begin
  with expired as (
    select file.id from public.training_sample_files as file
    join public.training_samples as sample on sample.id = file.sample_id
    join public.training_settings as setting on setting.workspace_id = sample.workspace_id
    where file.text is not null and setting.retention_days is not null
      and sample.created_at < now() - make_interval(days => setting.retention_days)
    order by file.id
    limit greatest(1, least(coalesce(p_limit, 1000), 10000))
    for update of file skip locked
  ),
  gone as (
    update public.training_sample_files as file set text = null, status = 'purged',
      detail = null, purged_at = now()
    from expired where file.id = expired.id
    returning file.sample_id, file.workspace_id
  ),
  logged as (
    insert into public.training_sample_events (sample_id, workspace_id, kind, details)
    select sample_id, workspace_id, 'text_purged', jsonb_build_object('files', count(*))
    from gone group by sample_id, workspace_id
    returning sample_id
  )
  select (select count(*) from gone), (select coalesce(array_agg(sample_id), '{}') from logged)
  into purged, touched;

  perform public.refresh_training_sample_completeness(id) from unnest(touched) as id;
  return purged;
end;
$$;

-- Rate-limit cooldowns per GitHub installation, shared by the API and the cron jobs, which run in
-- separate processes.
create table public.github_installation_cooldowns (
  installation_id bigint primary key,
  retry_at timestamptz not null
);
alter table public.github_installation_cooldowns enable row level security;
revoke all on public.github_installation_cooldowns from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.github_installation_cooldowns to service_role;

create function public.start_github_cooldown(p_installation_id bigint, p_seconds integer)
returns void
language sql security definer
set search_path = ''
as $$
  insert into public.github_installation_cooldowns (installation_id, retry_at)
  values (p_installation_id, now() + make_interval(secs => greatest(1, least(p_seconds, 86400))))
  on conflict (installation_id) do update
    set retry_at = greatest(public.github_installation_cooldowns.retry_at, excluded.retry_at);
$$;

create function public.github_cooldown_remaining(p_installation_id bigint)
returns integer
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select greatest(0, ceil(extract(epoch from retry_at - now()))::integer)
    from public.github_installation_cooldowns where installation_id = p_installation_id
  ), 0);
$$;

revoke execute on function public.start_github_cooldown(bigint, integer),
  public.github_cooldown_remaining(bigint) from public, anon, authenticated;
grant execute on function public.start_github_cooldown(bigint, integer),
  public.github_cooldown_remaining(bigint) to service_role;

create function public.set_training_retention(p_workspace_id uuid, p_retention_days integer)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  previous integer;
  saved public.training_settings;
begin
  if actor is null or not exists (
    select 1 from public.workspace_memberships
    where workspace_id = p_workspace_id and user_id = actor
      and role = 'owner' and status = 'active'
  ) then
    raise exception 'Only the workspace owner can change training data retention.'
      using errcode = 'PT403';
  end if;
  if p_retention_days is not null and p_retention_days not in (30, 90, 365) then
    raise exception 'Choose 30 days, 90 days, 1 year, or keep forever.' using errcode = 'PT422';
  end if;

  -- A new workspace has no settings row to lock yet, so overlapping first changes would all read
  -- "forever" as the previous value. Serialize on the workspace instead.
  perform pg_advisory_xact_lock(hashtextextended('training-retention:' || p_workspace_id::text, 0));
  select retention_days into previous from public.training_settings
  where workspace_id = p_workspace_id;
  if found and previous is not distinct from p_retention_days then
    select * into saved from public.training_settings where workspace_id = p_workspace_id;
  else
    insert into public.training_settings (workspace_id, retention_days, updated_by)
    values (p_workspace_id, p_retention_days, actor)
    on conflict (workspace_id) do update set retention_days = excluded.retention_days,
      updated_by = excluded.updated_by, updated_at = now()
    returning * into saved;
    if previous is distinct from p_retention_days then
      insert into public.training_retention_changes (workspace_id, actor_id, previous_days, new_days)
      values (p_workspace_id, actor, previous, p_retention_days);
    end if;
  end if;
  return to_jsonb(saved);
end;
$$;

create function public.set_training_sample_excluded(
  p_workspace_id uuid, p_sample_id uuid, p_excluded boolean
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  sample public.training_samples;
begin
  if actor is null or not exists (
    select 1 from public.workspace_memberships
    where workspace_id = p_workspace_id and user_id = actor
      and role in ('owner', 'security_admin') and status = 'active'
  ) then
    raise exception 'Only security admins and owners can change training data.'
      using errcode = 'PT403';
  end if;
  if p_excluded is null then
    raise exception 'State whether the sample is excluded.' using errcode = 'PT422';
  end if;

  select * into sample from public.training_samples
  where id = p_sample_id and workspace_id = p_workspace_id for update;
  if not found then
    raise exception 'Training sample not found.' using errcode = 'PT404';
  end if;

  if sample.excluded is distinct from p_excluded then
    update public.training_samples set excluded = p_excluded,
      excluded_by = case when p_excluded then actor end,
      excluded_at = case when p_excluded then now() end, updated_at = now()
    where id = sample.id returning * into sample;
    insert into public.training_sample_events (sample_id, workspace_id, kind, actor_id)
    values (sample.id, sample.workspace_id, case when p_excluded then 'excluded' else 'included' end,
      actor);
  end if;
  return jsonb_build_object('id', sample.id, 'excluded', sample.excluded,
    'excluded_by', sample.excluded_by, 'excluded_at', sample.excluded_at);
end;
$$;

revoke execute on function
  public.training_disagreement(jsonb, text, text[], text),
  public.refresh_training_sample_completeness(uuid),
  public.capture_training_sample(bigint),
  public.capture_training_sample_from_review_event(),
  public.claim_training_capture_jobs(integer, integer, uuid),
  public.finish_training_capture_job(uuid, uuid, integer, text, boolean),
  public.store_training_sample_file(uuid, uuid, text, text, text, text),
  public.abandon_training_capture(uuid, uuid, text),
  public.purge_expired_training_text(integer),
  public.set_training_retention(uuid, integer),
  public.set_training_sample_excluded(uuid, uuid, boolean)
  from public, anon, authenticated;
grant execute on function
  public.capture_training_sample(bigint),
  public.claim_training_capture_jobs(integer, integer, uuid),
  public.finish_training_capture_job(uuid, uuid, integer, text, boolean),
  public.store_training_sample_file(uuid, uuid, text, text, text, text),
  public.abandon_training_capture(uuid, uuid, text),
  public.purge_expired_training_text(integer)
  to service_role;
grant execute on function
  public.set_training_retention(uuid, integer),
  public.set_training_sample_excluded(uuid, uuid, boolean)
  to authenticated;
