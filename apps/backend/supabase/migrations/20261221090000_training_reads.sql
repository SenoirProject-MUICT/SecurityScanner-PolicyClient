-- Training data reads and downloads (B6b): list, summary, detail, export pages and the download log.
--
-- Everything here is for security admins and owners (public.can_review_scans). The functions are
-- SECURITY DEFINER and check the caller first, so a member of another workspace, a reviewer or an
-- outsider gets PT403 and never an empty page that hints at what exists. File text is returned
-- only to those callers, and the download log stores filters and counts, never file text.

create index training_samples_workspace_decided_idx
  on public.training_samples (workspace_id, decided_at desc, id desc);

-- ---------------------------------------------------------------------------------------------
-- Download history: who downloaded what. Rows are written by the functions below only.
-- ---------------------------------------------------------------------------------------------

create table public.training_downloads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  -- The name at the time, so the history still reads right after the person leaves.
  actor_name text not null default '' check (char_length(actor_name) <= 200),
  format text not null check (format in ('messages', 'sharegpt', 'alpaca', 'csv', 'full')),
  -- The on-screen filters, as the API normalised them. Never file text.
  filters jsonb not null default '{}' check (jsonb_typeof(filters) = 'object'),
  -- What matched when the download started, and what was actually sent.
  sample_count integer not null check (sample_count >= 0),
  example_count integer not null check (example_count >= 0),
  status text not null default 'started' check (status in ('started', 'completed', 'failed')),
  sent_samples integer check (sent_samples >= 0),
  sent_examples integer check (sent_examples >= 0),
  sent_bytes bigint check (sent_bytes >= 0),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create index training_downloads_workspace_idx
  on public.training_downloads (workspace_id, created_at desc, id desc);
create index training_downloads_actor_idx on public.training_downloads (actor_id)
  where actor_id is not null;

alter table public.training_downloads enable row level security;
revoke all on public.training_downloads from public, anon, authenticated, service_role;
grant select on public.training_downloads to authenticated;
grant select, update on public.training_downloads to service_role;
create policy training_downloads_read on public.training_downloads
  for select to authenticated using (public.can_review_scans(workspace_id));

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

create function public.require_training_reader(p_workspace_id uuid)
returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not public.can_review_scans(p_workspace_id) then
    raise exception 'Only security admins and owners can access training data.'
      using errcode = 'PT403';
  end if;
end;
$$;

-- For the functions only the API's service role may call (exports and the download log). The API
-- checks the caller's role and passes the person here; the check is repeated so a bug in one place
-- cannot export for someone who is not an admin or owner of the workspace.
create function public.require_training_actor(p_actor_id uuid, p_workspace_id uuid)
returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_actor_id is null or not exists (
    select 1 from public.workspace_memberships as member
    where member.workspace_id = p_workspace_id and member.user_id = p_actor_id
      and member.status = 'active' and member.role in ('owner', 'security_admin')
  ) then
    raise exception 'Only security admins and owners can access training data.'
      using errcode = 'PT403';
  end if;
end;
$$;

-- The samples a set of filters selects. Filters arrive already validated and normalised by the API:
-- decision, risk_type, severity, disagreements_only, repository_id, reviewer_id, decided_from
-- (inclusive) and decided_before (exclusive).
create function public.training_matching(p_workspace_id uuid, p_filters jsonb)
returns setof public.training_samples
language sql stable
set search_path = ''
as $$
  select s.*
  from public.training_samples as s
  where s.workspace_id = p_workspace_id
    and (p_filters ->> 'decision' is null or s.decision = p_filters ->> 'decision')
    and (p_filters ->> 'risk_type' is null or (p_filters ->> 'risk_type') = any (s.risk_type_keys))
    and (p_filters ->> 'severity' is null or s.severity = p_filters ->> 'severity')
    and (coalesce((p_filters ->> 'disagreements_only')::boolean, false) = false
      or cardinality(s.disagreement) > 0)
    and (p_filters ->> 'repository_id' is null
      or s.repository_id = (p_filters ->> 'repository_id')::uuid)
    and (p_filters ->> 'reviewer_id' is null
      or s.reviewer_id = (p_filters ->> 'reviewer_id')::uuid)
    and (p_filters ->> 'decided_from' is null
      or s.decided_at >= (p_filters ->> 'decided_from')::timestamptz)
    and (p_filters ->> 'decided_before' is null
      or s.decided_at < (p_filters ->> 'decided_before')::timestamptz);
$$;

create function public.training_person_name(p_workspace_id uuid, p_user_id uuid)
returns text
language sql stable
set search_path = ''
as $$
  select nullif(member.display_name, '')
  from public.workspace_memberships as member
  where member.workspace_id = p_workspace_id and member.user_id = p_user_id;
$$;

-- ---------------------------------------------------------------------------------------------
-- List and summary
-- ---------------------------------------------------------------------------------------------

create function public.list_training_samples(
  p_workspace_id uuid, p_filters jsonb, p_after_decided_at timestamptz, p_after_id uuid,
  p_limit integer
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform public.require_training_reader(p_workspace_id);
  return coalesce((
    select jsonb_agg(page.item order by page.decided_at desc, page.id desc)
    from (
      select s.decided_at, s.id, jsonb_build_object(
        'id', s.id, 'review_id', s.review_id, 'scan_run_id', s.scan_run_id,
        'repository_id', s.repository_id, 'repository_full_name', s.repository_full_name,
        'pr_number', s.pr_number, 'pr_url', s.pr_url, 'head_sha', s.head_sha,
        'scanner_verdict', s.scanner_output ->> 'verdict',
        'decision', s.decision, 'risk_type_keys', to_jsonb(s.risk_type_keys),
        'risk_type_version', s.risk_type_version, 'severity', s.severity,
        'reason_excerpt', left(s.reason, 280),
        'reviewer_id', s.reviewer_id,
        'reviewer_name', public.training_person_name(s.workspace_id, s.reviewer_id),
        'decided_at', s.decided_at, 'disagreement', to_jsonb(s.disagreement),
        'complete', s.complete, 'incomplete_reason', s.incomplete_reason,
        'excluded', s.excluded, 'revision', s.revision,
        'file_count', (select count(*) from public.training_sample_files f where f.sample_id = s.id),
        'primary_path', (select min(f.path) from public.training_sample_files f
          where f.sample_id = s.id)
      ) as item
      from public.training_matching(p_workspace_id, p_filters) as s
      where p_after_decided_at is null
        or (s.decided_at, s.id) < (p_after_decided_at, p_after_id)
      order by s.decided_at desc, s.id desc
      limit least(greatest(coalesce(p_limit, 51), 1), 101)
    ) as page
  ), '[]'::jsonb);
end;
$$;

create function public.training_summary(p_workspace_id uuid, p_filters jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  perform public.require_training_reader(p_workspace_id);
  with matched as (
    select * from public.training_matching(p_workspace_id, p_filters)
  )
  select jsonb_build_object(
    'total', count(*),
    'safe', count(*) filter (where decision = 'safe'),
    'risky', count(*) filter (where decision = 'risky'),
    'disagreements', count(*) filter (where cardinality(disagreement) > 0),
    'incomplete', count(*) filter (where not complete),
    'excluded', count(*) filter (where excluded),
    'ready_for_fine_tuning', count(*) filter (where complete and not excluded),
    'top_risk_types', coalesce((
      select jsonb_agg(top.item order by top.samples desc, top.key)
      from (
        select counted.key, counted.samples, jsonb_build_object(
          'key', counted.key,
          'name', (select t.name from public.scan_risk_types t
            where t.workspace_id = p_workspace_id and t.key = counted.key),
          'samples', counted.samples) as item
        from (
          select risk_key as key, count(*) as samples
          from matched, unnest(matched.risk_type_keys) as risk_key
          group by risk_key order by count(*) desc, risk_key limit 5
        ) as counted
      ) as top
    ), '[]'::jsonb)
  ) into result
  from matched;
  return result;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Detail
-- ---------------------------------------------------------------------------------------------

-- p_text_budget caps the file text returned in one answer (bytes, in path order). A file past it
-- comes back without text and with text_omitted, and is read on its own with get_training_file.
create function public.get_training_sample(
  p_workspace_id uuid, p_sample_id uuid, p_text_budget integer
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  sample public.training_samples;
  result jsonb;
begin
  perform public.require_training_reader(p_workspace_id);
  select * into sample from public.training_samples
  where id = p_sample_id and workspace_id = p_workspace_id;
  if not found then
    raise exception 'Training sample not found.' using errcode = 'PT404';
  end if;

  result := to_jsonb(sample) - 'workspace_id' || jsonb_build_object(
    'reviewer_name', public.training_person_name(sample.workspace_id, sample.reviewer_id),
    'excluded_by_name', public.training_person_name(sample.workspace_id, sample.excluded_by),
    'risk_types', coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', chosen.risk_key, 'name', coalesce(t.name, chosen.risk_key),
        'removed', t.removed_version is not null
      ) order by chosen.position)
      from unnest(sample.risk_type_keys) with ordinality as chosen(risk_key, position)
      left join public.scan_risk_types t
        on t.workspace_id = sample.workspace_id and t.key = chosen.risk_key
    ), '[]'::jsonb),
    'files', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', f.id, 'path', f.path, 'sha256', f.sha256, 'status', f.status, 'detail', f.detail,
        'captured_at', f.captured_at, 'purged_at', f.purged_at,
        'size', octet_length(f.text),
        'text', case when f.running <= greatest(coalesce(p_text_budget, 0), 0) then f.text end,
        'text_omitted', f.text is not null and f.running > greatest(coalesce(p_text_budget, 0), 0)
      ) order by f.path)
      from (
        select file.*, sum(coalesce(octet_length(file.text), 0)) over (order by file.path) as running
        from public.training_sample_files as file where file.sample_id = sample.id
      ) as f
    ), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'kind', e.kind, 'revision', e.revision, 'actor_id', e.actor_id,
        'actor_name', public.training_person_name(e.workspace_id, e.actor_id),
        'details', e.details, 'created_at', e.created_at
      ) order by e.id)
      from public.training_sample_events e where e.sample_id = sample.id
    ), '[]'::jsonb));
  return result;
end;
$$;

create function public.get_training_file(p_workspace_id uuid, p_sample_id uuid, p_file_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  file public.training_sample_files;
  findings jsonb;
begin
  perform public.require_training_reader(p_workspace_id);
  select * into file from public.training_sample_files
  where id = p_file_id and sample_id = p_sample_id and workspace_id = p_workspace_id;
  if not found then
    raise exception 'Training file not found.' using errcode = 'PT404';
  end if;
  select coalesce(jsonb_agg(finding), '[]'::jsonb) into findings
  from public.training_samples s,
    jsonb_array_elements(s.scanner_output -> 'findings') as finding
  where s.id = p_sample_id and finding ->> 'path' = file.path;
  return jsonb_build_object(
    'findings', findings,
    'id', file.id, 'path', file.path, 'sha256', file.sha256, 'status', file.status,
    'detail', file.detail, 'captured_at', file.captured_at, 'purged_at', file.purged_at,
    'size', octet_length(file.text), 'text', file.text, 'text_omitted', false);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Export pages. Fine-tuning formats take complete, not excluded samples only.
-- ---------------------------------------------------------------------------------------------

create function public.training_export_count(
  p_actor_id uuid, p_workspace_id uuid, p_filters jsonb, p_fine_tuning boolean
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  perform public.require_training_actor(p_actor_id, p_workspace_id);
  select jsonb_build_object(
    'samples', count(*),
    -- One example per file: files with text for the fine-tuning formats, else every file
    -- (a sample without files still gives one CSV row).
    'examples', coalesce(sum(case when p_fine_tuning
      then (select count(*) from public.training_sample_files f
        where f.sample_id = s.id and f.text is not null)
      else greatest((select count(*) from public.training_sample_files f where f.sample_id = s.id), 1)
      end), 0)
  ) into result
  from public.training_matching(p_workspace_id, p_filters) as s
  where not p_fine_tuning or (s.complete and not s.excluded);
  return result;
end;
$$;

-- p_full adds the scanner's whole output and the sample's history to each row.
create function public.training_export_samples(
  p_actor_id uuid, p_workspace_id uuid, p_filters jsonb, p_fine_tuning boolean, p_full boolean,
  p_after_decided_at timestamptz, p_after_id uuid, p_limit integer
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform public.require_training_actor(p_actor_id, p_workspace_id);
  return coalesce((
    select jsonb_agg(page.item order by page.decided_at desc, page.id desc)
    from (
      select s.decided_at, s.id,
        (case when p_full then to_jsonb(s) else to_jsonb(s) - 'scanner_output' end)
        || jsonb_build_object(
          'scanner_verdict', s.scanner_output ->> 'verdict',
          'reviewer_name', public.training_person_name(s.workspace_id, s.reviewer_id),
          'file_paths', coalesce((
            select jsonb_agg(f.path order by f.path)
            from public.training_sample_files f where f.sample_id = s.id
          ), '[]'::jsonb),
          'events', case when p_full then coalesce((
            select jsonb_agg(jsonb_build_object(
              'kind', e.kind, 'revision', e.revision, 'actor_id', e.actor_id,
              'details', e.details, 'created_at', e.created_at) order by e.id)
            from public.training_sample_events e where e.sample_id = s.id
          ), '[]'::jsonb) end
        ) as item
      from public.training_matching(p_workspace_id, p_filters) as s
      where (not p_fine_tuning or (s.complete and not s.excluded))
        and (p_after_decided_at is null or (s.decided_at, s.id) < (p_after_decided_at, p_after_id))
      order by s.decided_at desc, s.id desc
      limit least(greatest(coalesce(p_limit, 50), 1), 200)
    ) as page
  ), '[]'::jsonb);
end;
$$;

-- Files of one sample after a path, in path order. Text only when asked for, and only files that
-- have text when p_only_text is set.
create function public.training_export_files(
  p_actor_id uuid, p_workspace_id uuid, p_sample_id uuid, p_after_path text, p_limit integer,
  p_with_text boolean, p_only_text boolean
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform public.require_training_actor(p_actor_id, p_workspace_id);
  return coalesce((
    select jsonb_agg(page.item order by page.path)
    from (
      select f.path, jsonb_build_object(
        'id', f.id, 'path', f.path, 'sha256', f.sha256, 'status', f.status, 'detail', f.detail,
        'captured_at', f.captured_at, 'purged_at', f.purged_at,
        'text', case when p_with_text then f.text end
      ) as item
      from public.training_sample_files f
      where f.sample_id = p_sample_id and f.workspace_id = p_workspace_id
        and (p_after_path is null or f.path > p_after_path)
        and (not p_only_text or f.text is not null)
      order by f.path
      limit least(greatest(coalesce(p_limit, 20), 1), 50)
    ) as page
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Download history
-- ---------------------------------------------------------------------------------------------

create function public.start_training_download(
  p_actor_id uuid, p_workspace_id uuid, p_format text, p_filters jsonb, p_sample_count integer,
  p_example_count integer
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  actor uuid := p_actor_id;
  entry public.training_downloads;
begin
  perform public.require_training_actor(p_actor_id, p_workspace_id);
  insert into public.training_downloads
    (workspace_id, actor_id, actor_name, format, filters, sample_count, example_count)
  values (p_workspace_id, actor,
    coalesce(public.training_person_name(p_workspace_id, actor), ''),
    p_format, coalesce(p_filters, '{}'::jsonb), p_sample_count, p_example_count)
  returning * into entry;
  return jsonb_build_object('id', entry.id, 'created_at', entry.created_at);
end;
$$;

-- Called by the API after the stream ends (or breaks). Only the service role may call it, and
-- only a download that is still open can be finished.
create function public.finish_training_download(
  p_download_id uuid, p_status text, p_sent_samples integer, p_sent_examples integer,
  p_sent_bytes bigint
)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_status not in ('completed', 'failed') then
    raise exception 'Unknown download status.' using errcode = 'PT422';
  end if;
  update public.training_downloads
  set status = p_status, sent_samples = p_sent_samples, sent_examples = p_sent_examples,
      sent_bytes = p_sent_bytes, finished_at = now()
  where id = p_download_id and status = 'started';
end;
$$;

create function public.list_training_downloads(
  p_workspace_id uuid, p_after_created_at timestamptz, p_after_id uuid, p_limit integer
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform public.require_training_reader(p_workspace_id);
  return coalesce((
    select jsonb_agg(page.item order by page.created_at desc, page.id desc)
    from (
      select d.created_at, d.id, jsonb_build_object(
        'id', d.id, 'actor_id', d.actor_id,
        'actor_name', coalesce(public.training_person_name(d.workspace_id, d.actor_id),
          nullif(d.actor_name, '')),
        'format', d.format, 'filters', d.filters,
        'sample_count', d.sample_count, 'example_count', d.example_count,
        -- A download that never reported back (the server stopped) reads as failed after an hour.
        'status', case when d.status = 'started' and d.created_at < now() - interval '1 hour'
          then 'failed' else d.status end,
        'sent_samples', d.sent_samples, 'sent_examples', d.sent_examples,
        'sent_bytes', d.sent_bytes, 'created_at', d.created_at, 'finished_at', d.finished_at
      ) as item
      from public.training_downloads d
      where d.workspace_id = p_workspace_id
        and (p_after_created_at is null or (d.created_at, d.id) < (p_after_created_at, p_after_id))
      order by d.created_at desc, d.id desc
      limit least(greatest(coalesce(p_limit, 51), 1), 101)
    ) as page
  ), '[]'::jsonb);
end;
$$;

revoke execute on function
  public.require_training_reader(uuid),
  public.require_training_actor(uuid, uuid),
  public.training_matching(uuid, jsonb),
  public.training_person_name(uuid, uuid),
  public.list_training_samples(uuid, jsonb, timestamptz, uuid, integer),
  public.training_summary(uuid, jsonb),
  public.get_training_sample(uuid, uuid, integer),
  public.get_training_file(uuid, uuid, uuid),
  public.training_export_count(uuid, uuid, jsonb, boolean),
  public.training_export_samples(uuid, uuid, jsonb, boolean, boolean, timestamptz, uuid, integer),
  public.training_export_files(uuid, uuid, uuid, text, integer, boolean, boolean),
  public.start_training_download(uuid, uuid, text, jsonb, integer, integer),
  public.finish_training_download(uuid, text, integer, integer, bigint),
  public.list_training_downloads(uuid, timestamptz, uuid, integer)
  from public, anon, authenticated, service_role;

-- What a person may call with their own token: screen reads only.
grant execute on function
  public.list_training_samples(uuid, jsonb, timestamptz, uuid, integer),
  public.training_summary(uuid, jsonb),
  public.get_training_sample(uuid, uuid, integer),
  public.get_training_file(uuid, uuid, uuid),
  public.list_training_downloads(uuid, timestamptz, uuid, integer)
  to authenticated;
-- Exports and the download log are reachable only through the API, which pairs every export with
-- a log entry, the size cap and the rate limit.
grant execute on function
  public.training_export_count(uuid, uuid, jsonb, boolean),
  public.training_export_samples(uuid, uuid, jsonb, boolean, boolean, timestamptz, uuid, integer),
  public.training_export_files(uuid, uuid, uuid, text, integer, boolean, boolean),
  public.start_training_download(uuid, uuid, text, jsonb, integer, integer),
  public.finish_training_download(uuid, text, integer, integer, bigint)
  to service_role;
