-- Keep the duplicated workspace key and optional PR link consistent with the linked repository.
alter table public.repositories
  add constraint repositories_id_workspace_unique unique (id, workspace_id);

alter table public.merge_requests
  add constraint merge_requests_id_repository_workspace_unique unique (id, repository_id, workspace_id);

create table public.scanner_versions (
  version text primary key check (btrim(version) <> ''),
  pinned_sha text not null check (pinned_sha ~ '^[0-9a-f]{40}$'),
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);

create unique index scanner_versions_one_default_idx
  on public.scanner_versions (is_default) where is_default;

create table public.repository_scanner_settings (
  repository_id uuid primary key references public.repositories(id) on delete cascade,
  detected_workflow_path text,
  workflow_path_override text,
  check_name text default 'skillscan',
  artifact_name text default 'skillscan-record',
  trust_default_branch_only boolean not null default true,
  scanner_version text references public.scanner_versions(version) on delete restrict,
  detected_status text not null default 'not_set_up'
    check (detected_status in ('not_set_up', 'detected_waiting', 'active', 'needs_attention')),
  problem_code text,
  status_problems jsonb not null default '{}' check (jsonb_typeof(status_problems) = 'object'),
  last_checked_at timestamptz,
  setup_pr_url text
);

create index repository_scanner_settings_scanner_version_idx
  on public.repository_scanner_settings (scanner_version) where scanner_version is not null;

create table public.scan_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  repository_id uuid not null,
  provider_run_id bigint not null check (provider_run_id > 0),
  run_attempt integer not null check (run_attempt > 0),
  merge_request_id uuid,
  pr_number integer check (pr_number > 0),
  pr_url text,
  head_sha text not null check (head_sha ~ '^[0-9a-f]{40}$'),
  base_sha text check (base_sha ~ '^[0-9a-f]{40}$'),
  event_name text not null,
  workflow_path text not null,
  check_run_id bigint check (check_run_id > 0),
  source text not null check (btrim(source) <> ''),
  authority text not null check (authority in ('trusted', 'advisory')),
  advisory_reason text check (
    advisory_reason in ('workflow_changed', 'fork', 'workflow_only_on_branch', 'trust_off')
  ),
  status text not null default 'pending' check (status in ('pending', 'completed')),
  verdict text check (verdict in ('allow', 'review', 'block', 'error', 'nothing_to_scan')),
  reasons text[] not null default '{}',
  severity_counts jsonb not null default '{}' check (jsonb_typeof(severity_counts) = 'object'),
  category_counts jsonb not null default '{}' check (jsonb_typeof(category_counts) = 'object'),
  content_hash text,
  scanner_version text,
  rulepack_version text,
  policy_source text,
  policy_version text,
  policy_hash text,
  finding_count_total integer check (finding_count_total >= 0),
  findings_truncated boolean not null default false,
  record jsonb check (jsonb_typeof(record) = 'object' and octet_length(record::text) <= 5242880),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  ingested_at timestamptz,
  superseded_at timestamptz,
  constraint scan_runs_provider_attempt_unique unique (repository_id, provider_run_id, run_attempt),
  constraint scan_runs_repository_workspace_fkey foreign key (repository_id, workspace_id)
    references public.repositories (id, workspace_id) on delete cascade,
  constraint scan_runs_merge_request_fkey foreign key (merge_request_id, repository_id, workspace_id)
    references public.merge_requests (id, repository_id, workspace_id)
    on delete set null (merge_request_id),
  constraint scan_runs_authority_reason_check check (
    (authority = 'advisory') = (advisory_reason is not null)
  )
);

create index scan_runs_workspace_idx on public.scan_runs (workspace_id);
create index scan_runs_merge_request_idx on public.scan_runs (merge_request_id)
  where merge_request_id is not null;
create index scan_runs_repository_head_idx on public.scan_runs (repository_id, head_sha, workflow_path);

-- File fingerprints remain available even if GitHub omitted annotations for the file.
create table public.scan_files (
  id uuid primary key default gen_random_uuid(),
  scan_run_id uuid not null references public.scan_runs(id) on delete cascade,
  path text not null check (path <> ''),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  constraint scan_files_run_path_unique unique (scan_run_id, path)
);

-- An annotation may refer to configuration or an unscanned file, so it belongs to the run.
create table public.scan_findings (
  id uuid primary key default gen_random_uuid(),
  scan_run_id uuid not null references public.scan_runs(id) on delete cascade,
  path text not null check (path <> ''),
  line_start integer not null check (line_start > 0),
  line_end integer not null check (line_end >= line_start),
  rule_id text not null,
  severity text not null,
  level text,
  message text not null,
  evidence text check (char_length(evidence) <= 500),
  truncated boolean not null default false
);

create index scan_findings_run_idx on public.scan_findings (scan_run_id);

alter table public.scan_runs enable row level security;
alter table public.scan_files enable row level security;
alter table public.scan_findings enable row level security;
alter table public.repository_scanner_settings enable row level security;
alter table public.scanner_versions enable row level security;

revoke all on public.scan_runs, public.scan_files, public.scan_findings,
  public.repository_scanner_settings, public.scanner_versions from public, anon, authenticated;
grant select on public.scan_runs, public.scan_files, public.scan_findings,
  public.repository_scanner_settings, public.scanner_versions to authenticated;
grant select, insert, update, delete on public.scan_runs, public.scan_files, public.scan_findings,
  public.repository_scanner_settings, public.scanner_versions to service_role;

create policy "Workspace members can read scan runs" on public.scan_runs
  for select to authenticated using (
    exists (
      select 1 from public.workspace_memberships membership
      where membership.workspace_id = scan_runs.workspace_id
        and membership.user_id = (select auth.uid())
        and membership.status = 'active'
    )
  );

-- The parent run's RLS applies to these lookups.
create policy "Workspace members can read scan files" on public.scan_files
  for select to authenticated using (
    exists (select 1 from public.scan_runs run where run.id = scan_files.scan_run_id)
  );

create policy "Workspace members can read scan findings" on public.scan_findings
  for select to authenticated using (
    exists (select 1 from public.scan_runs run where run.id = scan_findings.scan_run_id)
  );

-- The repository's RLS limits settings visibility to active workspace members.
create policy "Workspace members can read scanner settings" on public.repository_scanner_settings
  for select to authenticated using (
    exists (select 1 from public.repositories repo where repo.id = repository_scanner_settings.repository_id)
  );

-- Detection fields are service-managed. Workspace administrators can create and edit overrides.
grant insert (repository_id, workflow_path_override, check_name, artifact_name,
  trust_default_branch_only, scanner_version) on public.repository_scanner_settings to authenticated;
grant update (workflow_path_override, check_name, artifact_name, trust_default_branch_only,
  scanner_version) on public.repository_scanner_settings to authenticated;

create policy "Workspace administrators can edit scanner settings" on public.repository_scanner_settings
  for all to authenticated using (
    exists (
      select 1
      from public.repositories repo
      join public.workspace_memberships membership on membership.workspace_id = repo.workspace_id
      where repo.id = repository_scanner_settings.repository_id
        and membership.user_id = (select auth.uid())
        and membership.status = 'active'
        and membership.role in ('owner', 'security_admin')
    )
  );

create policy "Authenticated users can read scanner versions" on public.scanner_versions
  for select to authenticated using (true);

-- GitHub can keep a repository ID when it moves to a connection in a different workspace.
-- Keep the move atomic and prevent the receiving workspace from inheriting scan evidence or overrides.
create function public.clear_scanner_data_on_repository_transfer()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  delete from public.scan_runs where repository_id = old.id;
  delete from public.repository_scanner_settings where repository_id = old.id;
  return new;
end;
$$;

revoke execute on function public.clear_scanner_data_on_repository_transfer()
  from public, anon, authenticated;
grant execute on function public.clear_scanner_data_on_repository_transfer() to service_role;

create trigger repositories_clear_scanner_data_before_transfer
  before update of workspace_id on public.repositories
  for each row
  when (old.workspace_id is distinct from new.workspace_id)
  execute function public.clear_scanner_data_on_repository_transfer();
