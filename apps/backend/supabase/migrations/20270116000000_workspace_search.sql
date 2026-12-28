-- Single read-only search over pull requests and security reviews inside one workspace.
--
-- Service-only: the API checks active workspace membership first and sets p_include_reviews only
-- for active owners and security admins. Every join and filter stays scoped to p_workspace_id.
-- Ranking happens before LIMIT so an older exact or prefix match is never displaced by newer
-- substring matches. For reviews with a live pull request row, only the live pull request title
-- is matched so stale kept pr_title values after disconnect/reconnect never take a result slot.
create function public.search_workspace(
  p_workspace_id uuid,
  p_include_reviews boolean default false,
  p_pr_number integer default null,
  p_text text default null,
  p_limit integer default 5
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 5), 25));
  v_escaped text := case
    when p_text is null or p_text = '' then null
    else replace(replace(replace(p_text, '\', '\\'), '%', '\%'), '_', '\_')
  end;
  v_like text := case when v_escaped is null then null else '%' || v_escaped || '%' end;
  v_prefix text := case when v_escaped is null then null else v_escaped || '%' end;
  v_lower text := case when p_text is null or p_text = '' then null else lower(p_text) end;
  v_pull_requests jsonb := '[]'::jsonb;
  v_reviews jsonb := '[]'::jsonb;
begin
  if p_workspace_id is null or (p_pr_number is null and v_like is null) then
    return jsonb_build_object('pull_requests', v_pull_requests, 'reviews', v_reviews);
  end if;

  select coalesce(jsonb_agg(item order by item_rank, item_updated_at desc, item_id desc), '[]'::jsonb)
  into v_pull_requests
  from (
    select
      jsonb_build_object(
        'id', pr.id,
        'repository_id', pr.repository_id,
        'repository_full_name', coalesce(repo.full_name, ''),
        'number', pr.number,
        'title', pr.title,
        'state', pr.state,
        'is_draft', pr.is_draft,
        'updated_at', pr.provider_updated_at
      ) as item,
      case
        when p_pr_number is not null and pr.number = p_pr_number then 0
        when v_lower is not null and lower(pr.title) = v_lower then 1
        when v_prefix is not null and pr.title ilike v_prefix escape '\' then 2
        else 3
      end as item_rank,
      pr.provider_updated_at as item_updated_at,
      pr.id as item_id
    from public.merge_requests as pr
    left join public.repositories as repo
      on repo.id = pr.repository_id and repo.workspace_id = p_workspace_id
    where pr.workspace_id = p_workspace_id
      and (
        (p_pr_number is not null and pr.number = p_pr_number)
        or (v_like is not null and pr.title ilike v_like escape '\')
      )
    order by item_rank, pr.provider_updated_at desc, pr.id desc
    limit v_limit
  ) as matched_prs;

  if p_include_reviews then
    select coalesce(jsonb_agg(item order by item_rank, item_created_at desc, item_id desc), '[]'::jsonb)
    into v_reviews
    from (
      select
        jsonb_build_object(
          'id', review.id,
          'repository_id', review.repository_id,
          'repository_full_name', coalesce(repo.full_name, ''),
          'pr_number', review.pr_number,
          'title', resolved.title,
          'status', case
            when review.superseded_at is not null then 'superseded'
            when review.decision is not null then 'completed'
            else 'open'
          end,
          'decision', review.decision,
          'severity', review.severity,
          'suggested_severity', review.suggested_severity,
          'created_at', review.created_at,
          'repository_disconnected_at', repo.disconnected_at
        ) as item,
        case
          when p_pr_number is not null and review.pr_number = p_pr_number then 0
          when v_lower is not null and resolved.title is not null and lower(resolved.title) = v_lower then 1
          when v_prefix is not null and resolved.title is not null and resolved.title ilike v_prefix escape '\' then 2
          else 3
        end as item_rank,
        review.created_at as item_created_at,
        review.id as item_id
      from public.scan_reviews as review
      left join public.repositories as repo
        on repo.id = review.repository_id and repo.workspace_id = p_workspace_id
      left join public.scan_runs as run
        on run.id = review.scan_run_id and run.workspace_id = p_workspace_id
      left join public.merge_requests as live_mr
        on live_mr.id = run.merge_request_id and live_mr.workspace_id = p_workspace_id
      cross join lateral (
        select case when live_mr.id is not null then live_mr.title else review.pr_title end as title
      ) as resolved
      where review.workspace_id = p_workspace_id
        and (
          (p_pr_number is not null and review.pr_number = p_pr_number)
          or (v_like is not null and resolved.title is not null and resolved.title ilike v_like escape '\')
        )
      order by item_rank, review.created_at desc, review.id desc
      limit v_limit
    ) as matched_reviews;
  end if;

  return jsonb_build_object('pull_requests', v_pull_requests, 'reviews', v_reviews);
end;
$$;

revoke all on function public.search_workspace(uuid, boolean, integer, text, integer)
  from public, anon, authenticated;
grant execute on function public.search_workspace(uuid, boolean, integer, text, integer)
  to service_role;
