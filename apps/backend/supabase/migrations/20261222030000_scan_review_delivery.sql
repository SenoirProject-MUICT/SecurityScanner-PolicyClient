-- Sending a review decision to GitHub. The decision is the record; this tracks the separate,
-- retryable step that turns it into the "Zentra security review" check run.
alter table public.scan_reviews
  add column github_state text check (github_state in ('pending', 'sent', 'failed', 'skipped')),
  add column github_code text,
  add column github_reason text,
  add column github_url text,
  add column github_updated_at timestamptz,
  -- Set when nobody just decided: an earlier decision is being sent again for an identical scan.
  add column github_automatic boolean not null default false,
  -- One sender at a time per review, so an older decision can never be written after a newer one.
  add column github_claim uuid,
  add column github_claimed_at timestamptz;

alter table public.scan_review_events
  drop constraint scan_review_events_kind_check,
  add constraint scan_review_events_kind_check check (
    kind in ('assigned', 'taken', 'reassigned', 'carried_over', 'superseded', 'completed', 'edited',
      'resent'));

create index scan_reviews_delivery_pending_idx
  on public.scan_reviews (repository_id) where github_state = 'pending';

-- A new or changed decision has to be sent. A decision carried over to a new scan is sent again only
-- when that scan is the current trusted "review" of exactly the same content under the same policy.
create function public.queue_scan_review_delivery()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  decided boolean := new.revision is distinct from old.revision;
begin
  if new.decision is null or new.superseded_at is not null or new.pr_number is null
    or (not decided and (old.scan_run_id, old.superseded_at)
      is not distinct from (new.scan_run_id, new.superseded_at)) then
    return new;
  end if;
  if decided or (new.content_hash is not null and exists (
    select 1 from public.scan_runs as run
    where run.id = new.scan_run_id and run.is_current_trusted and run.authority = 'trusted'
      and run.status = 'completed' and run.verdict = 'review' and run.content_hash = new.content_hash
      and run.policy_source is not distinct from new.policy_source
      and run.policy_version is not distinct from new.policy_version
      and run.policy_hash is not distinct from new.policy_hash
  )) then
    new.github_state := 'pending';
    new.github_automatic := not decided;
  else
    -- What was sent belongs to another scan: claim nothing about this one.
    new.github_state := null;
  end if;
  new.github_code := null;
  new.github_reason := null;
  new.github_url := null;
  new.github_updated_at := now();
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
declare
  item public.scan_reviews;
begin
  update public.scan_reviews set github_state = p_state, github_code = p_code,
    github_reason = p_reason, github_url = p_url, github_updated_at = now(),
    github_claim = null, github_claimed_at = null
  where id = p_review_id and github_claim = p_claim and revision = p_revision
    and scan_run_id = p_scan_run_id
  returning * into item;
  if found then
    if p_state = 'sent' and item.github_automatic then
      -- No actor: Zentra sent it. The details name the decision it repeats.
      insert into public.scan_review_events (review_id, workspace_id, scan_run_id, kind, details)
      values (item.id, item.workspace_id, item.scan_run_id, 'resent', jsonb_build_object(
        'decision', item.decision, 'revision', item.revision, 'decided_by', item.decided_by,
        'decided_at', item.decided_at, 'decision_scan_run_id', item.decision_scan_run_id));
    end if;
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

-- Whether a later scan reports exactly what the approved one did. Missing data counts as a change.
create function public.scan_findings_unchanged(p_approved_id uuid, p_latest_id uuid)
returns boolean
language sql stable
set search_path = ''
as $$
  select exists (
    select 1 from public.scan_runs as approved
    join public.scan_runs as latest on latest.id = p_latest_id
    where approved.id = p_approved_id
      and latest.scanner_version = approved.scanner_version
      and latest.rulepack_version = approved.rulepack_version
      and latest.severity_counts = approved.severity_counts
      and latest.category_counts = approved.category_counts
      and latest.severity_counts <> '{}'::jsonb
      and latest.category_counts <> '{}'::jsonb
      -- A finding about the scan itself means something was not read.
      -- The record lists every category, so zero is the only count that means "all was read".
      and latest.category_counts -> 'scanner' is not distinct from '0'::jsonb
  );
$$;

revoke execute on function public.scan_findings_unchanged(uuid, uuid)
  from public, anon, authenticated;

create or replace function public.reconcile_scan_review_scope(
  p_workspace_id uuid, p_repository_id uuid, p_workflow_path text, p_pr_number integer
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  latest public.scan_runs;
  previous public.scan_reviews;
  matching public.scan_reviews;
  item public.scan_reviews;
  initial_assignee uuid;
  suggested text;
begin
  -- Scan promotion owns the repository lock. The catalogue row serializes assignment counts
  -- across repositories and orders automatic assignment with user actions in this workspace.
  perform 1 from public.scan_risk_catalogues where workspace_id = p_workspace_id for no key update;
  if not found then
    return;
  end if;

  select * into latest from public.scan_runs
  where workspace_id = p_workspace_id and repository_id = p_repository_id
    and workflow_path = p_workflow_path and pr_number is not distinct from p_pr_number
    and is_current_trusted and authority = 'trusted' and status = 'completed'
  order by completed_at desc nulls last, provider_run_id desc, run_attempt desc
  limit 1;

  select * into previous from public.scan_reviews
  where workspace_id = p_workspace_id and repository_id = p_repository_id
    and workflow_path = p_workflow_path and pr_number is not distinct from p_pr_number
    and superseded_at is null;

  if latest.verdict = 'review' then
    select * into matching from public.scan_reviews
    where workspace_id = p_workspace_id and repository_id = p_repository_id
      and workflow_path = p_workflow_path and pr_number is not distinct from p_pr_number
      and (
        (latest.content_hash is not null and content_hash = latest.content_hash
          and policy_source is not distinct from latest.policy_source
          and policy_version is not distinct from latest.policy_version
          and policy_hash is not distinct from latest.policy_hash)
        or (latest.content_hash is null and content_hash is null and scan_run_id = latest.id)
      )
    -- The newest review speaks for this content, so an older approval cannot come back over it.
    order by superseded_at desc nulls first
    limit 1;
    -- An approval covers only what was reviewed. The content hash leaves out links, submodules and
    -- files outside the configured paths, which only the findings show. Judged after picking the
    -- newest review: filtering first would fall back to an older approval.
    if matching.decision = 'safe'
      and latest.id is distinct from matching.scan_run_id
      and latest.id is distinct from matching.decision_scan_run_id
      and not public.scan_findings_unchanged(matching.decision_scan_run_id, latest.id) then
      matching := null;
    end if;
    if matching.id = previous.id and matching.scan_run_id = latest.id then
      return;
    end if;
  end if;

  if previous.id is not null and previous.id is distinct from matching.id then
    update public.scan_reviews set superseded_at = now() where id = previous.id;
    insert into public.scan_review_events (review_id, workspace_id, scan_run_id, kind, details)
    values (previous.id, p_workspace_id, previous.scan_run_id, 'superseded',
      jsonb_build_object('replacement_scan_run_id', latest.id));
  end if;

  if latest.verdict is distinct from 'review' then
    return;
  end if;

  select level into suggested
  from unnest(array['critical', 'high', 'medium', 'low', 'info']) with ordinality as severity(level, rank)
  where jsonb_typeof(latest.severity_counts -> level) = 'number'
    and (latest.severity_counts -> level) > '0'::jsonb
  order by rank limit 1;

  if matching.id is not null then
    update public.scan_reviews set scan_run_id = latest.id, superseded_at = null,
      suggested_severity = suggested
    where id = matching.id returning * into item;
    insert into public.scan_review_events (review_id, workspace_id, scan_run_id, kind, details)
    values (item.id, p_workspace_id, latest.id, 'carried_over',
      jsonb_build_object('previous_scan_run_id', matching.scan_run_id,
        'decision_scan_run_id', matching.decision_scan_run_id));
    if item.decision is not null or exists (
      select 1 from public.workspace_memberships
      where workspace_id = p_workspace_id and user_id = item.assignee_id
        and role in ('owner', 'security_admin') and status = 'active'
    ) then
      return;
    end if;
  end if;

  select member.user_id into initial_assignee
  from public.workspace_memberships as member
  where member.workspace_id = p_workspace_id and member.status = 'active'
    and member.role in ('owner', 'security_admin')
  order by (
    select count(*) from public.scan_reviews review
    where review.workspace_id = p_workspace_id and review.assignee_id = member.user_id
      and review.decision is null and review.superseded_at is null
  ), random()
  limit 1;

  if item.id is null then
    insert into public.scan_reviews (
      workspace_id, repository_id, workflow_path, pr_number, scan_run_id,
      content_hash, policy_source, policy_version, policy_hash, assignee_id, suggested_severity
    )
    values (p_workspace_id, p_repository_id, p_workflow_path, p_pr_number, latest.id,
      latest.content_hash, latest.policy_source, latest.policy_version, latest.policy_hash,
      initial_assignee, suggested)
    returning * into item;
  else
    update public.scan_reviews set assignee_id = initial_assignee where id = item.id
    returning * into item;
  end if;

  if initial_assignee is distinct from matching.assignee_id then
    perform public.log_scan_review_assignment(item, matching.assignee_id, null, 'assigned');
  end if;
end;
$$;

-- The decision now names the scan it was made on. The old signature goes, so none can skip that.
drop function public.save_scan_review_decision(uuid, uuid, text, text[], text, text, integer);

create function public.save_scan_review_decision(
  p_workspace_id uuid, p_review_id uuid, p_scan_run_id uuid, p_decision text, p_risk_type_keys text[],
  p_severity text, p_reason text, p_revision integer
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  item public.scan_reviews;
  catalogue_version integer;
  completion_kind text;
begin
  item := public.lock_scan_review(p_workspace_id, p_review_id);
  if item.decision is null and (item.superseded_at is not null or not exists (
    select 1 from public.scan_runs where id = item.scan_run_id and is_current_trusted
      and authority = 'trusted' and status = 'completed' and verdict = 'review'
  )) then
    raise exception 'A newer scan superseded this review.' using errcode = 'PT409';
  end if;
  -- A review moves to a newer scan without a new revision: the decision names the scan it was made on.
  if item.scan_run_id is distinct from p_scan_run_id then
    raise exception 'A newer scan arrived. Check it before saving.' using errcode = 'PT409';
  end if;
  if item.revision is distinct from p_revision then
    raise exception 'This review changed. Reload it before saving.' using errcode = 'PT409';
  end if;

  p_reason := regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  if not coalesce(p_decision in ('safe', 'risky'), false)
    or not coalesce(p_severity in ('info', 'low', 'medium', 'high', 'critical'), false)
    or not coalesce(char_length(p_reason) between 1 and 4000, false)
    or not coalesce(cardinality(p_risk_type_keys) between 0 and 100, false)
    or (cardinality(p_risk_type_keys) > 0) <> (p_decision = 'risky') then
    raise exception 'Provide a decision, severity, reason, and risk types when risky.' using errcode = 'PT422';
  end if;

  if (
    select count(*) from public.scan_risk_types
    where workspace_id = p_workspace_id and key = any(p_risk_type_keys)
      and (removed_version is null or key = any(item.risk_type_keys))
  ) <> cardinality(p_risk_type_keys) then
    raise exception 'Choose distinct, available risk types from this workspace.' using errcode = 'PT422';
  end if;

  if (item.decision, item.risk_type_keys, item.severity, item.reason)
      is not distinct from (p_decision, p_risk_type_keys, p_severity, p_reason) then
    return to_jsonb(item);
  end if;

  select version into catalogue_version from public.scan_risk_catalogues
  where workspace_id = p_workspace_id;

  completion_kind := case when item.decision is null then 'completed' else 'edited' end;
  update public.scan_reviews set decision = p_decision, risk_type_keys = p_risk_type_keys,
    severity = p_severity, reason = p_reason, risk_type_version = catalogue_version,
    revision = item.revision + 1, decided_by = actor, decided_at = now(),
    -- An edit stays with the scan first decided on, unless what was reviewed now is different.
    decision_scan_run_id = case when completion_kind = 'completed'
      or not public.scan_findings_unchanged(item.decision_scan_run_id, item.scan_run_id)
      then item.scan_run_id else item.decision_scan_run_id end
  where id = item.id returning * into item;

  insert into public.scan_review_events (review_id, workspace_id, scan_run_id, kind, actor_id, details)
  values (item.id, p_workspace_id, item.decision_scan_run_id, completion_kind, actor,
    jsonb_build_object('revision', item.revision, 'decision', item.decision,
      'risk_type_keys', item.risk_type_keys, 'severity', item.severity, 'reason', item.reason,
      'risk_type_version', item.risk_type_version));
  return to_jsonb(item);
end;
$$;

revoke execute on function public.save_scan_review_decision(uuid, uuid, uuid, text, text[], text, text, integer)
  from public, anon, authenticated;
grant execute on function public.save_scan_review_decision(uuid, uuid, uuid, text, text[], text, text, integer)
  to authenticated;
