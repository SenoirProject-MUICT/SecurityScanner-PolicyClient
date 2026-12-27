-- Overview numbers (KAN-95): one index and two read-only counting functions.
--
-- Neither function changes any row. Both run with service-only rights so the API checks workspace
-- membership and role first, and returns null for any section a caller may not see.

create index scan_runs_workspace_completed_idx
  on public.scan_runs (workspace_id, completed_at desc, id desc)
  where status = 'completed' and completed_at is not null;

-- Current snapshot for GET /workspaces/{workspace_id}/overview.
-- Saved scanner status only: never waits on GitHub.
create function public.overview_now(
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
    with invites as (
      select id, email, created_at
      from public.workspace_memberships
      where workspace_id = p_workspace_id
        and status = 'invited'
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

-- Date-scoped counts for GET /workspaces/{workspace_id}/overview/dates.
-- Each commit counts once per authority with its last finished result inside [p_from, p_to).
-- Advisory (unconfirmed) results are left out of the verdict counts and returned as untrusted_count.
create function public.overview_dates(
  p_workspace_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_time_zone text,
  p_unit text,
  p_prev_from timestamptz default null,
  p_prev_to timestamptz default null
)
returns jsonb
language plpgsql stable security invoker
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_workspace_created_at timestamptz;
  v_total bigint;
  v_counts jsonb;
  v_untrusted bigint;
  v_buckets jsonb;
  v_recent jsonb := '[]'::jsonb;
  v_previous jsonb;
  v_policy_changes jsonb;
begin
  if p_unit not in ('hour', 'day', 'week', 'month') then
    raise exception 'Invalid grouping unit.' using errcode = 'invalid_parameter_value';
  end if;

  select w.created_at
  into v_workspace_created_at
  from public.workspaces as w
  where w.id = p_workspace_id;

  if v_workspace_created_at is null then
    return null;
  end if;

  with trusted_latest as (
    select distinct on (run.repository_id, run.head_sha)
      run.id,
      run.repository_id,
      run.merge_request_id,
      run.pr_number,
      run.pr_title,
      run.head_sha,
      run.verdict,
      run.severity_counts,
      run.finding_count_total,
      run.completed_at
    from public.scan_runs as run
    where run.workspace_id = p_workspace_id
      and run.status = 'completed'
      and run.authority = 'trusted'
      and run.completed_at is not null
      and run.verdict is not null
      and run.completed_at >= p_from
      and run.completed_at < p_to
    order by run.repository_id, run.head_sha,
      run.completed_at desc, run.provider_run_id desc, run.run_attempt desc, run.id desc
  ),
  advisory_latest as (
    select distinct on (run.repository_id, run.head_sha)
      run.id
    from public.scan_runs as run
    where run.workspace_id = p_workspace_id
      and run.status = 'completed'
      and run.authority = 'advisory'
      and run.completed_at is not null
      and run.verdict is not null
      and run.completed_at >= p_from
      and run.completed_at < p_to
    order by run.repository_id, run.head_sha,
      run.completed_at desc, run.provider_run_id desc, run.run_attempt desc, run.id desc
  ),
  bucket_rows as (
    select
      case p_unit
        when 'hour' then extract(hour from (t.completed_at at time zone p_time_zone))::int::text
        when 'day' then to_char((t.completed_at at time zone p_time_zone)::date, 'YYYY-MM-DD')
        when 'week' then to_char(
          date_trunc('week', t.completed_at at time zone p_time_zone)::date, 'YYYY-MM-DD'
        )
        when 'month' then to_char(
          date_trunc('month', t.completed_at at time zone p_time_zone)::date, 'YYYY-MM-DD'
        )
      end as bucket_key,
      count(*) as total,
      count(*) filter (where t.verdict = 'allow') as allow_count,
      count(*) filter (where t.verdict = 'review') as review_count,
      count(*) filter (where t.verdict = 'block') as block_count,
      count(*) filter (where t.verdict = 'error') as error_count,
      count(*) filter (where t.verdict = 'nothing_to_scan') as nothing_to_scan_count
    from trusted_latest as t
    group by 1
  )
  select
    count(*),
    jsonb_build_object(
      'allow', count(*) filter (where t.verdict = 'allow'),
      'review', count(*) filter (where t.verdict = 'review'),
      'block', count(*) filter (where t.verdict = 'block'),
      'error', count(*) filter (where t.verdict = 'error'),
      'nothing_to_scan', count(*) filter (where t.verdict = 'nothing_to_scan')
    ),
    (select count(*) from advisory_latest),
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', b.bucket_key,
        'total', b.total,
        'counts', jsonb_build_object(
          'allow', b.allow_count,
          'review', b.review_count,
          'block', b.block_count,
          'error', b.error_count,
          'nothing_to_scan', b.nothing_to_scan_count
        )
      ) order by b.bucket_key)
      from bucket_rows as b
    ), '[]'::jsonb)
  into v_total, v_counts, v_untrusted, v_buckets
  from trusted_latest as t;

  if v_total > 0 and v_total < 10 then
    with trusted_latest as (
      select distinct on (run.repository_id, run.head_sha)
        run.id,
        run.repository_id,
        run.merge_request_id,
        run.pr_number,
        run.pr_title,
        run.head_sha,
        run.verdict,
        run.severity_counts,
        run.finding_count_total,
        run.completed_at
      from public.scan_runs as run
      where run.workspace_id = p_workspace_id
        and run.status = 'completed'
        and run.authority = 'trusted'
        and run.completed_at is not null
        and run.verdict is not null
        and run.completed_at >= p_from
        and run.completed_at < p_to
      order by run.repository_id, run.head_sha,
        run.completed_at desc, run.provider_run_id desc, run.run_attempt desc, run.id desc
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id,
      'repository_id', r.repository_id,
      'repository_name', r.repository_name,
      'pr_number', r.pr_number,
      'pr_title', r.pr_title,
      'head_sha', r.head_sha,
      'verdict', r.verdict,
      'completed_at', r.completed_at,
      'finding_count_total', r.finding_count_total,
      'severity_counts', r.severity_counts
    )), '[]'::jsonb)
    into v_recent
    from (
      select
        t.id,
        t.repository_id,
        repo.name as repository_name,
        t.pr_number,
        coalesce(pr.title, t.pr_title) as pr_title,
        t.head_sha,
        t.verdict,
        t.completed_at,
        t.finding_count_total,
        t.severity_counts
      from trusted_latest as t
      join public.repositories as repo
        on repo.id = t.repository_id
        and repo.workspace_id = p_workspace_id
      left join public.merge_requests as pr
        on pr.id = t.merge_request_id
        and pr.workspace_id = p_workspace_id
      order by t.completed_at desc, t.id desc
      limit 9
    ) as r;
  end if;

  if p_prev_from is not null and p_prev_to is not null then
    with prev_trusted as (
      select distinct on (run.repository_id, run.head_sha)
        run.verdict
      from public.scan_runs as run
      where run.workspace_id = p_workspace_id
        and run.status = 'completed'
        and run.authority = 'trusted'
        and run.completed_at is not null
        and run.verdict is not null
        and run.completed_at >= p_prev_from
        and run.completed_at < p_prev_to
      order by run.repository_id, run.head_sha,
        run.completed_at desc, run.provider_run_id desc, run.run_attempt desc, run.id desc
    ),
    prev_advisory as (
      select distinct on (run.repository_id, run.head_sha)
        run.id
      from public.scan_runs as run
      where run.workspace_id = p_workspace_id
        and run.status = 'completed'
        and run.authority = 'advisory'
        and run.completed_at is not null
        and run.verdict is not null
        and run.completed_at >= p_prev_from
        and run.completed_at < p_prev_to
      order by run.repository_id, run.head_sha,
        run.completed_at desc, run.provider_run_id desc, run.run_attempt desc, run.id desc
    )
    select jsonb_build_object(
      'total', count(*),
      'counts', jsonb_build_object(
        'allow', count(*) filter (where pt.verdict = 'allow'),
        'review', count(*) filter (where pt.verdict = 'review'),
        'block', count(*) filter (where pt.verdict = 'block'),
        'error', count(*) filter (where pt.verdict = 'error'),
        'nothing_to_scan', count(*) filter (where pt.verdict = 'nothing_to_scan')
      ),
      'untrusted_count', (select count(*) from prev_advisory)
    )
    into v_previous
    from prev_trusted as pt;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', ev.id,
    'policy_id', ev.policy_id,
    'policy_name', ev.policy_name,
    'policy_version', ev.policy_version,
    'action', ev.action,
    'actor_name', ev.actor_name,
    'occurred_at', ev.occurred_at
  )), '[]'::jsonb)
  into v_policy_changes
  from (
    select p.id, p.policy_id, p.policy_name, p.policy_version, p.action,
      p.actor_name, p.occurred_at
    from public.policy_approval_events as p
    where p.workspace_id = p_workspace_id
      and p.occurred_at >= p_from
      and p.occurred_at < p_to
    order by p.occurred_at desc, p.id desc
    limit 4
  ) as ev;

  return jsonb_build_object(
    'workspace_created_at', v_workspace_created_at,
    'total', v_total,
    'counts', v_counts,
    'untrusted_count', v_untrusted,
    'buckets', v_buckets,
    'recent', v_recent,
    'previous', v_previous,
    'policy_changes', v_policy_changes
  );
end;
$$;

revoke execute on function public.overview_now(uuid, boolean, boolean, boolean, date)
  from public, anon, authenticated, service_role;
grant execute on function public.overview_now(uuid, boolean, boolean, boolean, date)
  to service_role;

revoke execute on function public.overview_dates(
  uuid, timestamptz, timestamptz, text, text, timestamptz, timestamptz
) from public, anon, authenticated, service_role;
grant execute on function public.overview_dates(
  uuid, timestamptz, timestamptz, text, text, timestamptz, timestamptz
) to service_role;
