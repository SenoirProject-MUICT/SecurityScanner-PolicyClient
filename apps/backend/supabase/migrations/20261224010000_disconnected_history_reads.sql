-- What the history screens count for each repository of a workspace, in one statement rather than a
-- query per repository. It runs as the caller, so row-level security decides what is counted: a
-- reviewer gets scan counts and no review counts, and a non-member gets nothing. It returns one JSON
-- value, which the API's row limit does not cut.
--
-- "returned" counts what was recorded before the last gap, so what a reconnect brought back.
create function public.repository_history_counts(p_workspace_id uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  with runs as (
    select run.repository_id,
      count(*) as scans,
      count(*) filter (where run.created_at < repo.last_gap_started_at) as returned_scans
    from public.scan_runs as run
    join public.repositories as repo on repo.id = run.repository_id
    where run.workspace_id = p_workspace_id
    group by run.repository_id
  ), reviews as (
    select review.repository_id,
      count(*) as reviews,
      count(*) filter (where review.decision is null) as open_reviews,
      count(*) filter (where review.created_at < repo.last_gap_started_at) as returned_reviews,
      count(*) filter (
        where review.created_at < repo.last_gap_started_at and review.decision is null
      ) as returned_open_reviews
    from public.scan_reviews as review
    join public.repositories as repo on repo.id = review.repository_id
    where review.workspace_id = p_workspace_id
      -- A replaced review that nobody decided is neither an outcome nor waiting for anyone.
      and (review.decision is not null or review.superseded_at is null)
    group by review.repository_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'repository_id', runs.repository_id,
    'scan_count', runs.scans,
    'returned_scan_count', runs.returned_scans,
    'review_count', coalesce(reviews.reviews, 0),
    'open_review_count', coalesce(reviews.open_reviews, 0),
    'returned_review_count', coalesce(reviews.returned_reviews, 0),
    'returned_open_review_count', coalesce(reviews.returned_open_reviews, 0)
  )), '[]'::jsonb)
  -- A review always names a scan of its repository, so the scans list every repository with history.
  from runs left join reviews using (repository_id);
$$;

revoke execute on function public.repository_history_counts(uuid) from public, anon;
grant execute on function public.repository_history_counts(uuid) to authenticated, service_role;
