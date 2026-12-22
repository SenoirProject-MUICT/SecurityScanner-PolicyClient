-- Sending a review decision to GitHub. The decision is the record; this tracks the separate,
-- retryable step that turns it into the "Zentra security review" check run.
alter table public.scan_reviews
  add column github_state text check (github_state in ('pending', 'sent', 'failed', 'skipped')),
  add column github_code text,
  add column github_reason text,
  add column github_url text,
  add column github_updated_at timestamptz,
  -- One sender at a time per review, so an older decision can never be written after a newer one.
  add column github_claim uuid,
  add column github_claimed_at timestamptz;

create index scan_reviews_delivery_pending_idx
  on public.scan_reviews (repository_id) where github_state = 'pending';

-- A new or changed decision, or a decision carried over to a new scan, has to be sent (again).
create function public.queue_scan_review_delivery()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.decision is not null and new.superseded_at is null and new.pr_number is not null
    and (old.revision, old.scan_run_id, old.superseded_at)
      is distinct from (new.revision, new.scan_run_id, new.superseded_at) then
    new.github_state := 'pending';
    new.github_code := null;
    new.github_reason := null;
    new.github_url := null;
    new.github_updated_at := now();
  end if;
  return new;
end;
$$;

create trigger scan_reviews_queue_delivery
before update on public.scan_reviews
for each row execute function public.queue_scan_review_delivery();

create function public.claim_scan_review_delivery(p_review_id uuid, p_claim uuid)
returns jsonb
language sql security definer
set search_path = ''
as $$
  update public.scan_reviews as review set github_claim = p_claim, github_claimed_at = now()
  where review.id = p_review_id and review.decision is not null and review.github_state = 'pending'
    and (review.github_claim is null or review.github_claim = p_claim
      or review.github_claimed_at < now() - interval '5 minutes')
  returning to_jsonb(review);
$$;

-- False means the decision changed while it was being sent: the holder keeps the claim and sends again.
create function public.finish_scan_review_delivery(
  p_review_id uuid, p_claim uuid, p_revision integer, p_scan_run_id uuid,
  p_state text, p_code text, p_reason text, p_url text
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.scan_reviews set github_state = p_state, github_code = p_code,
    github_reason = p_reason, github_url = p_url, github_updated_at = now(),
    github_claim = null, github_claimed_at = null
  where id = p_review_id and github_claim = p_claim and revision = p_revision
    and scan_run_id = p_scan_run_id;
  if found then
    return true;
  end if;
  if exists (
    select 1 from public.scan_reviews where id = p_review_id and github_claim = p_claim
      and github_state = 'pending' and superseded_at is null
  ) then
    return false;
  end if;
  update public.scan_reviews set github_claim = null, github_claimed_at = null
  where id = p_review_id and github_claim = p_claim;
  return true;
end;
$$;

-- "Try again": the same people who may decide may ask for the decision to be sent again.
create function public.request_scan_review_delivery(p_workspace_id uuid, p_review_id uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  item public.scan_reviews;
begin
  item := public.lock_scan_review(p_workspace_id, p_review_id);
  if item.decision is null or item.superseded_at is not null or item.pr_number is null then
    raise exception 'There is no current decision to send to GitHub.' using errcode = 'PT409';
  end if;
  update public.scan_reviews set github_state = 'pending', github_code = null, github_reason = null,
    github_url = null, github_updated_at = now()
  where id = item.id returning * into item;
  return to_jsonb(item);
end;
$$;

revoke execute on function public.queue_scan_review_delivery(),
  public.claim_scan_review_delivery(uuid, uuid),
  public.finish_scan_review_delivery(uuid, uuid, integer, uuid, text, text, text, text),
  public.request_scan_review_delivery(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_scan_review_delivery(uuid, uuid),
  public.finish_scan_review_delivery(uuid, uuid, integer, uuid, text, text, text, text)
  to service_role;
grant execute on function public.request_scan_review_delivery(uuid, uuid) to authenticated;
