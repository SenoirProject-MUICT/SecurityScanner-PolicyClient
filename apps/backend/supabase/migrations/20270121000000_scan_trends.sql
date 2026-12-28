-- Scan trends (KAN-105): one index on reviews and one read-only counting function.
--
-- Neither object modifies data. The function runs with service-only rights so the API checks active
-- workspace membership and role first, and returns null for reviews when a caller may not see them.

create index scan_reviews_trends_idx
  on public.scan_reviews (workspace_id, repository_id, created_at desc, id desc)
  where decision is not null or superseded_at is null;

-- Date-scoped scan and review trends for GET /workspaces/{workspace_id}/scans/trends.
-- Mirrors overview_dates: each commit counts once per authority with its last finished result
-- inside [p_from, p_to). Advisory (unconfirmed) results are excluded from verdict, severity,
-- risk-type, and repository counts and returned as untrusted_count. Pending runs are ignored.
-- Disconnected repositories stay included until their history is deleted.
-- Reviews are grouped by start time (created_at) with their current decision; undecided superseded
-- reviews are excluded.
create function public.scan_trends(
  p_workspace_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_time_zone text,
  p_unit text,
  p_prev_from timestamptz default null,
  p_prev_to timestamptz default null,
  p_repository_ids uuid[] default null,
  p_include_reviews boolean default false
)
returns jsonb
language plpgsql stable security invoker
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_workspace_created_at timestamptz;
  v_has_prev boolean := p_prev_from is not null and p_prev_to is not null;
  v_total bigint;
  v_counts jsonb;
  v_untrusted bigint;
  v_buckets jsonb;
  v_recent jsonb := '[]'::jsonb;
  v_previous jsonb;
  v_severity jsonb;
  v_risk_types jsonb;
  v_repositories jsonb;
  v_reviews jsonb;
  v_median_wait_seconds bigint;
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

  with trusted_latest as materialized (
    select distinct on (run.repository_id, run.head_sha)
      run.id,
      run.repository_id,
      run.merge_request_id,
      run.pr_number,
      run.pr_title,
      run.head_sha,
      run.verdict,
      run.severity_counts,
      run.category_counts,
      run.finding_count_total,
      run.completed_at
    from public.scan_runs as run
    where run.workspace_id = p_workspace_id
      and (p_repository_ids is null or run.repository_id = any(p_repository_ids))
      and run.status = 'completed'
      and run.authority = 'trusted'
      and run.completed_at is not null
      and run.verdict is not null
      and run.completed_at >= p_from
      and run.completed_at < p_to
    order by run.repository_id, run.head_sha,
      run.completed_at desc, run.provider_run_id desc, run.run_attempt desc, run.id desc
  ),
  trusted_dims as materialized (
    select
      t.*,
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
      case
        when jsonb_typeof(t.severity_counts -> 'critical') = 'number'
          and (t.severity_counts ->> 'critical') ~ '^[0-9]+$'
        then (t.severity_counts ->> 'critical')::bigint else 0
      end as sev_critical,
      case
        when jsonb_typeof(t.severity_counts -> 'high') = 'number'
          and (t.severity_counts ->> 'high') ~ '^[0-9]+$'
        then (t.severity_counts ->> 'high')::bigint else 0
      end as sev_high,
      case
        when jsonb_typeof(t.severity_counts -> 'medium') = 'number'
          and (t.severity_counts ->> 'medium') ~ '^[0-9]+$'
        then (t.severity_counts ->> 'medium')::bigint else 0
      end as sev_medium,
      case
        when jsonb_typeof(t.severity_counts -> 'low') = 'number'
          and (t.severity_counts ->> 'low') ~ '^[0-9]+$'
        then (t.severity_counts ->> 'low')::bigint else 0
      end as sev_low,
      case
        when jsonb_typeof(t.severity_counts -> 'info') = 'number'
          and (t.severity_counts ->> 'info') ~ '^[0-9]+$'
        then (t.severity_counts ->> 'info')::bigint else 0
      end as sev_info
    from trusted_latest as t
  ),
  advisory_latest as (
    select distinct on (run.repository_id, run.head_sha)
      run.id
    from public.scan_runs as run
    where run.workspace_id = p_workspace_id
      and (p_repository_ids is null or run.repository_id = any(p_repository_ids))
      and run.status = 'completed'
      and run.authority = 'advisory'
      and run.completed_at is not null
      and run.verdict is not null
      and run.completed_at >= p_from
      and run.completed_at < p_to
    order by run.repository_id, run.head_sha,
      run.completed_at desc, run.provider_run_id desc, run.run_attempt desc, run.id desc
  ),
  prev_trusted as materialized (
    select distinct on (run.repository_id, run.head_sha)
      run.verdict,
      run.severity_counts,
      run.category_counts
    from public.scan_runs as run
    where v_has_prev
      and run.workspace_id = p_workspace_id
      and (p_repository_ids is null or run.repository_id = any(p_repository_ids))
      and run.status = 'completed'
      and run.authority = 'trusted'
      and run.completed_at is not null
      and run.verdict is not null
      and run.completed_at >= p_prev_from
      and run.completed_at < p_prev_to
    order by run.repository_id, run.head_sha,
      run.completed_at desc, run.provider_run_id desc, run.run_attempt desc, run.id desc
  ),
  prev_dims as materialized (
    select
      pt.verdict,
      pt.category_counts,
      case
        when jsonb_typeof(pt.severity_counts -> 'critical') = 'number'
          and (pt.severity_counts ->> 'critical') ~ '^[0-9]+$'
        then (pt.severity_counts ->> 'critical')::bigint else 0
      end as sev_critical,
      case
        when jsonb_typeof(pt.severity_counts -> 'high') = 'number'
          and (pt.severity_counts ->> 'high') ~ '^[0-9]+$'
        then (pt.severity_counts ->> 'high')::bigint else 0
      end as sev_high,
      case
        when jsonb_typeof(pt.severity_counts -> 'medium') = 'number'
          and (pt.severity_counts ->> 'medium') ~ '^[0-9]+$'
        then (pt.severity_counts ->> 'medium')::bigint else 0
      end as sev_medium,
      case
        when jsonb_typeof(pt.severity_counts -> 'low') = 'number'
          and (pt.severity_counts ->> 'low') ~ '^[0-9]+$'
        then (pt.severity_counts ->> 'low')::bigint else 0
      end as sev_low,
      case
        when jsonb_typeof(pt.severity_counts -> 'info') = 'number'
          and (pt.severity_counts ->> 'info') ~ '^[0-9]+$'
        then (pt.severity_counts ->> 'info')::bigint else 0
      end as sev_info
    from prev_trusted as pt
  ),
  prev_advisory as (
    select distinct on (run.repository_id, run.head_sha)
      run.id
    from public.scan_runs as run
    where v_has_prev
      and run.workspace_id = p_workspace_id
      and (p_repository_ids is null or run.repository_id = any(p_repository_ids))
      and run.status = 'completed'
      and run.authority = 'advisory'
      and run.completed_at is not null
      and run.verdict is not null
      and run.completed_at >= p_prev_from
      and run.completed_at < p_prev_to
    order by run.repository_id, run.head_sha,
      run.completed_at desc, run.provider_run_id desc, run.run_attempt desc, run.id desc
  ),
  bucket_rows as (
    select
      t.bucket_key,
      count(*) as total,
      count(*) filter (where t.verdict = 'allow') as allow_count,
      count(*) filter (where t.verdict = 'review') as review_count,
      count(*) filter (where t.verdict = 'block') as block_count,
      count(*) filter (where t.verdict = 'error') as error_count,
      count(*) filter (where t.verdict = 'nothing_to_scan') as nothing_to_scan_count,
      coalesce(sum(t.sev_critical), 0) as sev_critical,
      coalesce(sum(t.sev_high), 0) as sev_high,
      coalesce(sum(t.sev_medium), 0) as sev_medium,
      coalesce(sum(t.sev_low), 0) as sev_low,
      coalesce(sum(t.sev_info), 0) as sev_info
    from trusted_dims as t
    group by 1
  ),
  curr_risk_entries as materialized (
    select
      t.bucket_key,
      kv.risk_key,
      (kv.risk_val #>> '{}')::bigint as finding_count
    from trusted_dims as t
    cross join lateral jsonb_each(t.category_counts) as kv(risk_key, risk_val)
    where kv.risk_key <> 'scanner'
      and jsonb_typeof(kv.risk_val) = 'number'
      and (kv.risk_val #>> '{}') ~ '^[0-9]+$'
      and (kv.risk_val #>> '{}')::bigint > 0
  ),
  curr_risk_totals as (
    select
      risk_key,
      count(*) as scan_count,
      coalesce(sum(finding_count), 0) as finding_count
    from curr_risk_entries
    group by risk_key
  ),
  prev_risk_totals as (
    select
      kv.risk_key,
      count(*) as scan_count,
      coalesce(sum((kv.risk_val #>> '{}')::bigint), 0) as finding_count
    from prev_dims as pd
    cross join lateral jsonb_each(pd.category_counts) as kv(risk_key, risk_val)
    where kv.risk_key <> 'scanner'
      and jsonb_typeof(kv.risk_val) = 'number'
      and (kv.risk_val #>> '{}') ~ '^[0-9]+$'
      and (kv.risk_val #>> '{}')::bigint > 0
    group by kv.risk_key
  ),
  risk_items as materialized (
    select
      coalesce(c.risk_key, p.risk_key) as key,
      coalesce(c.scan_count, 0) as count,
      coalesce(c.finding_count, 0) as finding_count,
      case when v_has_prev then coalesce(p.scan_count, 0) else null end as previous_count,
      case when v_has_prev then coalesce(p.finding_count, 0) else null end as previous_finding_count
    from curr_risk_totals as c
    full outer join prev_risk_totals as p on p.risk_key = c.risk_key
    order by
      coalesce(c.scan_count, 0) desc,
      coalesce(c.finding_count, 0) desc,
      coalesce(p.scan_count, 0) desc,
      coalesce(c.risk_key, p.risk_key) asc
    limit 50
  ),
  risk_bucket_counts as (
    select
      e.bucket_key,
      e.risk_key,
      count(*) as scan_count
    from curr_risk_entries as e
    join risk_items as ri on ri.key = e.risk_key
    group by e.bucket_key, e.risk_key
  ),
  risk_buckets as (
    select
      bucket_key,
      jsonb_object_agg(risk_key, scan_count order by risk_key) as counts
    from risk_bucket_counts
    group by bucket_key
  ),
  repo_rows as (
    select
      t.repository_id,
      repo.name as repository_name,
      (repo.connection_id is null) as disconnected,
      count(*) as total,
      count(*) filter (where t.verdict = 'allow') as allow_count,
      count(*) filter (where t.verdict = 'review') as review_count,
      count(*) filter (where t.verdict = 'block') as block_count,
      count(*) filter (where t.verdict = 'error') as error_count,
      count(*) filter (where t.verdict = 'nothing_to_scan') as nothing_to_scan_count
    from trusted_dims as t
    join public.repositories as repo
      on repo.id = t.repository_id
      and repo.workspace_id = p_workspace_id
    group by t.repository_id, repo.name, repo.connection_id
  ),
  recent_rows as (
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
    from trusted_dims as t
    join public.repositories as repo
      on repo.id = t.repository_id
      and repo.workspace_id = p_workspace_id
    left join public.merge_requests as pr
      on pr.id = t.merge_request_id
      and pr.workspace_id = p_workspace_id
    where (select count(*) from trusted_dims) between 1 and 9
    order by t.completed_at desc, t.id desc
    limit 9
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
    ), '[]'::jsonb),
    coalesce((
      select jsonb_agg(jsonb_build_object(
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
      ) order by r.completed_at desc, r.id desc)
      from recent_rows as r
    ), '[]'::jsonb),
    case when v_has_prev then (
      select jsonb_build_object(
        'total', count(*),
        'counts', jsonb_build_object(
          'allow', count(*) filter (where pd.verdict = 'allow'),
          'review', count(*) filter (where pd.verdict = 'review'),
          'block', count(*) filter (where pd.verdict = 'block'),
          'error', count(*) filter (where pd.verdict = 'error'),
          'nothing_to_scan', count(*) filter (where pd.verdict = 'nothing_to_scan')
        ),
        'untrusted_count', (select count(*) from prev_advisory)
      )
      from prev_dims as pd
    ) else null end,
    jsonb_build_object(
      'total', coalesce(sum(t.sev_critical + t.sev_high + t.sev_medium + t.sev_low + t.sev_info), 0),
      'counts', jsonb_build_object(
        'critical', coalesce(sum(t.sev_critical), 0),
        'high', coalesce(sum(t.sev_high), 0),
        'medium', coalesce(sum(t.sev_medium), 0),
        'low', coalesce(sum(t.sev_low), 0),
        'info', coalesce(sum(t.sev_info), 0)
      ),
      'buckets', coalesce((
        select jsonb_agg(jsonb_build_object(
          'key', b.bucket_key,
          'total', b.sev_critical + b.sev_high + b.sev_medium + b.sev_low + b.sev_info,
          'counts', jsonb_build_object(
            'critical', b.sev_critical,
            'high', b.sev_high,
            'medium', b.sev_medium,
            'low', b.sev_low,
            'info', b.sev_info
          )
        ) order by b.bucket_key)
        from bucket_rows as b
      ), '[]'::jsonb),
      'previous', case when v_has_prev then (
        select jsonb_build_object(
          'total', coalesce(sum(pd.sev_critical + pd.sev_high + pd.sev_medium + pd.sev_low + pd.sev_info), 0),
          'counts', jsonb_build_object(
            'critical', coalesce(sum(pd.sev_critical), 0),
            'high', coalesce(sum(pd.sev_high), 0),
            'medium', coalesce(sum(pd.sev_medium), 0),
            'low', coalesce(sum(pd.sev_low), 0),
            'info', coalesce(sum(pd.sev_info), 0)
          )
        )
        from prev_dims as pd
      ) else null end
    ),
    jsonb_build_object(
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'key', ri.key,
          'count', ri.count,
          'finding_count', ri.finding_count,
          'previous_count', ri.previous_count,
          'previous_finding_count', ri.previous_finding_count
        ) order by ri.count desc, ri.finding_count desc, coalesce(ri.previous_count, 0) desc, ri.key asc)
        from risk_items as ri
      ), '[]'::jsonb),
      'buckets', coalesce((
        select jsonb_agg(jsonb_build_object(
          'key', rb.bucket_key,
          'counts', rb.counts
        ) order by rb.bucket_key)
        from risk_buckets as rb
      ), '[]'::jsonb)
    ),
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'repository_id', rr.repository_id,
        'repository_name', rr.repository_name,
        'disconnected', rr.disconnected,
        'total', rr.total,
        'counts', jsonb_build_object(
          'allow', rr.allow_count,
          'review', rr.review_count,
          'block', rr.block_count,
          'error', rr.error_count,
          'nothing_to_scan', rr.nothing_to_scan_count
        )
      ) order by rr.total desc, lower(rr.repository_name) asc, rr.repository_id asc)
      from repo_rows as rr
    ), '[]'::jsonb)
  into v_total, v_counts, v_untrusted, v_buckets, v_recent, v_previous,
    v_severity, v_risk_types, v_repositories
  from trusted_dims as t;

  if p_include_reviews then
    with reviews_in_range as materialized (
      select
        r.id,
        r.created_at,
        r.decision,
        case when r.decision is not null
          then coalesce(first_ev.first_decided_at, r.decided_at)
          else null
        end as first_decided_at,
        case p_unit
          when 'hour' then extract(hour from (r.created_at at time zone p_time_zone))::int::text
          when 'day' then to_char((r.created_at at time zone p_time_zone)::date, 'YYYY-MM-DD')
          when 'week' then to_char(
            date_trunc('week', r.created_at at time zone p_time_zone)::date, 'YYYY-MM-DD'
          )
          when 'month' then to_char(
            date_trunc('month', r.created_at at time zone p_time_zone)::date, 'YYYY-MM-DD'
          )
        end as bucket_key
      from public.scan_reviews as r
      left join lateral (
        select min(e.created_at) as first_decided_at
        from public.scan_review_events as e
        where r.decision is not null
          and e.review_id = r.id
          and e.workspace_id = p_workspace_id
          and e.kind = 'completed'
      ) as first_ev on true
      where r.workspace_id = p_workspace_id
        and (p_repository_ids is null or r.repository_id = any(p_repository_ids))
        and r.created_at >= p_from
        and r.created_at < p_to
        and (r.decision is not null or r.superseded_at is null)
    ),
    review_buckets as (
      select
        rv.bucket_key,
        count(*) as total,
        count(*) filter (where rv.decision = 'safe') as safe_count,
        count(*) filter (where rv.decision is null) as open_count,
        count(*) filter (where rv.decision = 'risky') as risky_count
      from reviews_in_range as rv
      group by 1
    )
    select
      (
        select round(
          percentile_cont(0.5) within group (
            order by greatest(
              0::double precision,
              extract(epoch from (rv2.first_decided_at - rv2.created_at))
            )
          )
        )::bigint
        from reviews_in_range as rv2
        where rv2.decision is not null and rv2.first_decided_at is not null
      ),
      jsonb_build_object(
        'total', count(*),
        'counts', jsonb_build_object(
          'safe', count(*) filter (where rv.decision = 'safe'),
          'open', count(*) filter (where rv.decision is null),
          'risky', count(*) filter (where rv.decision = 'risky')
        ),
        'buckets', coalesce((
          select jsonb_agg(jsonb_build_object(
            'key', b.bucket_key,
            'total', b.total,
            'counts', jsonb_build_object(
              'safe', b.safe_count,
              'open', b.open_count,
              'risky', b.risky_count
            )
          ) order by b.bucket_key)
          from review_buckets as b
        ), '[]'::jsonb)
      )
    into v_median_wait_seconds, v_reviews
    from reviews_in_range as rv;

    v_reviews := v_reviews || jsonb_build_object('median_wait_seconds', v_median_wait_seconds);
  end if;

  return jsonb_build_object(
    'workspace_created_at', v_workspace_created_at,
    'total', v_total,
    'counts', v_counts,
    'untrusted_count', v_untrusted,
    'buckets', v_buckets,
    'recent', v_recent,
    'previous', v_previous,
    'severity', v_severity,
    'risk_types', v_risk_types,
    'repositories', v_repositories,
    'reviews', v_reviews
  );
end;
$$;

revoke execute on function public.scan_trends(
  uuid, timestamptz, timestamptz, text, text, timestamptz, timestamptz, uuid[], boolean
) from public, anon, authenticated, service_role;
grant execute on function public.scan_trends(
  uuid, timestamptz, timestamptz, text, text, timestamptz, timestamptz, uuid[], boolean
) to service_role;
