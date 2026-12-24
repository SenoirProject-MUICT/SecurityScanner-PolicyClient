-- Sending a review decision to GitHub. The decision is the record; this tracks the separate,
-- retryable step that turns it into the "Zentra security review" check run.
alter table public.scan_reviews
  add column github_generation integer not null default 0,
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
  where review.id = p_review_id and review.decision is not null and (review.github_state = 'pending'
      or (review.github_state = 'failed' and review.github_code = 'github_unavailable'))
    and (review.github_claim is null or review.github_claim = p_claim
      or review.github_claimed_at < now() - interval '5 minutes')
  returning to_jsonb(review);
$$;

-- False means the decision changed while it was being sent: the holder keeps the claim and sends again.
create function public.finish_scan_review_delivery(
  p_review_id uuid, p_claim uuid, p_revision integer, p_scan_run_id uuid, p_generation integer,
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
    and scan_run_id = p_scan_run_id and github_generation = p_generation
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
  public.finish_scan_review_delivery(uuid, uuid, integer, uuid, integer, text, text, text, text),
  public.request_scan_review_delivery(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_scan_review_delivery(uuid, uuid),
  public.finish_scan_review_delivery(uuid, uuid, integer, uuid, integer, text, text, text, text)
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

-- Who opened each scanned pull request, by GitHub account id.
create table public.scan_pull_authors (
  repository_id uuid not null references public.repositories(id) on delete cascade,
  pr_number integer not null check (pr_number > 0),
  author_id bigint not null,
  user_ids uuid[] not null default '{}',
  primary key (repository_id, pr_number)
);
create table public.scan_review_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  allow_self_approval boolean not null default false,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.scan_pull_authors enable row level security;
alter table public.scan_review_settings enable row level security;
revoke all on table public.scan_pull_authors, public.scan_review_settings
  from public, anon, authenticated;
grant all on table public.scan_pull_authors, public.scan_review_settings to service_role;

-- Re-linking another GitHub account must not turn an author into a second person.
create function public.remember_scan_pull_author_users()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.user_ids := array(
    select unnest(new.user_ids)
    union select unnest(case when tg_op = 'UPDATE' then old.user_ids else '{}'::uuid[] end)
    union select user_id from public.github_user_links where github_user_id = new.author_id
  );
  return new;
end;
$$;
create trigger scan_pull_authors_remember before insert or update on public.scan_pull_authors
  for each row execute function public.remember_scan_pull_author_users();

create function public.remember_scan_author_link()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- The update fires the trigger above, which adds every account linked to the author now.
  update public.scan_pull_authors set author_id = author_id where author_id = new.github_user_id;
  return null;
end;
$$;
create trigger github_user_links_remember_author after insert or update of github_user_id
  on public.github_user_links for each row execute function public.remember_scan_author_link();
revoke execute on function public.remember_scan_pull_author_users(),
  public.remember_scan_author_link() from public, anon, authenticated;

create function public.scan_review_is_author(p_review public.scan_reviews, p_user_id uuid)
returns boolean
language sql stable
set search_path = ''
as $$
  select exists (
    select 1 from public.scan_pull_authors as author
    where author.repository_id = p_review.repository_id and author.pr_number = p_review.pr_number
      and (p_user_id = any(author.user_ids) or exists (
        select 1 from public.github_user_links as link
        where link.user_id = p_user_id and link.github_user_id = author.author_id
      ))
  );
$$;

-- Why this person may not mark this review safe, or null when they may.
create function public.scan_review_blocker(p_review public.scan_reviews, p_user_id uuid)
returns text
language sql stable
set search_path = ''
as $$
  select case
    when p_review.pr_number is null then null
    when not exists (
      select 1 from public.scan_pull_authors
      where repository_id = p_review.repository_id and pr_number = p_review.pr_number
    ) then 'author_unknown'
    when not exists (select 1 from public.github_user_links where user_id = p_user_id)
      then 'link_required'
    when public.scan_review_is_author(p_review, p_user_id) and not coalesce((
      select allow_self_approval from public.scan_review_settings
      where workspace_id = p_review.workspace_id
    ), false) then 'own_pull_request'
  end;
$$;

create function public.scan_review_approval(p_workspace_id uuid, p_review_id uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  item public.scan_reviews;
  blocker text;
begin
  item := public.lock_scan_review(p_workspace_id, p_review_id);
  blocker := public.scan_review_blocker(item, (select auth.uid()));
  return jsonb_build_object('allowed', blocker is null, 'reason', blocker,
    'eligible_reviewer_ids', coalesce((
      select jsonb_agg(member.user_id order by member.user_id)
      from public.workspace_memberships as member
      where member.workspace_id = p_workspace_id and member.status = 'active'
        and member.role in ('owner', 'security_admin')
        and member.user_id <> (select auth.uid())
        and public.scan_review_blocker(item, member.user_id) is null
    ), '[]'::jsonb));
end;
$$;

create function public.set_scan_review_settings(p_workspace_id uuid, p_allow_self_approval boolean)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.workspace_memberships
    where workspace_id = p_workspace_id and user_id = (select auth.uid())
      and status = 'active' and role = 'owner'
  ) then
    raise exception 'Only the workspace owner can change this setting.' using errcode = 'PT403';
  end if;
  -- The same lock decisions take, so none is saved against a setting that is changing.
  perform 1 from public.scan_risk_catalogues where workspace_id = p_workspace_id for no key update;
  insert into public.scan_review_settings (workspace_id, allow_self_approval, updated_by)
  values (p_workspace_id, p_allow_self_approval, (select auth.uid()))
  on conflict (workspace_id) do update set allow_self_approval = excluded.allow_self_approval,
    updated_by = excluded.updated_by, updated_at = now();
  return jsonb_build_object('allow_self_approval', p_allow_self_approval);
end;
$$;

revoke execute on function public.scan_review_is_author(public.scan_reviews, uuid),
  public.scan_review_blocker(public.scan_reviews, uuid),
  public.scan_review_approval(uuid, uuid), public.set_scan_review_settings(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.scan_review_approval(uuid, uuid),
  public.set_scan_review_settings(uuid, boolean) to authenticated;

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
  own_allowed boolean;
begin
  -- Scan promotion owns the repository lock. The catalogue row serializes assignment counts
  -- across repositories and orders automatic assignment with user actions in this workspace.
  perform 1 from public.scan_risk_catalogues where workspace_id = p_workspace_id for no key update;
  if not found then
    return;
  end if;

  select coalesce((
    select allow_self_approval from public.scan_review_settings where workspace_id = p_workspace_id
  ), false) into own_allowed;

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
      and (
        not public.scan_findings_unchanged(matching.decision_scan_run_id, latest.id)
        -- An author's own approval is not reused once the workspace stopped allowing them.
        or (not own_allowed and exists (
          select 1 from public.scan_review_events as event
          where event.review_id = matching.id and event.kind in ('completed', 'edited')
            and event.details -> 'revision' = to_jsonb(matching.revision)
            and event.details ? 'self_approval'
        ))
      ) then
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
    -- user_ids holds everyone ever linked to the author's account.
    and (own_allowed or not exists (
      select 1 from public.scan_pull_authors as author
      where author.repository_id = p_repository_id and author.pr_number = p_pr_number
        and member.user_id = any(author.user_ids)
    ))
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
  blocker text;
  self_approval boolean := false;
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

  -- The author's account is compared by id, under the lock taken above.
  if p_decision = 'safe' then
    blocker := public.scan_review_blocker(item, actor);
    if blocker = 'author_unknown' then
      raise exception 'Zentra does not know who opened this pull request yet. Try again.'
        using errcode = 'PT409';
    elsif blocker = 'link_required' then
      raise exception 'Link your GitHub account before marking this safe.' using errcode = 'PT403';
    elsif blocker = 'own_pull_request' then
      raise exception 'You opened this pull request, so another reviewer has to mark it safe.'
        using errcode = 'PT403';
    end if;
    self_approval := public.scan_review_is_author(item, actor);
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
      'risk_type_version', item.risk_type_version)
      || case when self_approval then '{"self_approval": true}'::jsonb else '{}'::jsonb end);
  return to_jsonb(item);
end;
$$;

revoke execute on function public.save_scan_review_decision(uuid, uuid, uuid, text, text[], text, text, integer)
  from public, anon, authenticated;
grant execute on function public.save_scan_review_decision(uuid, uuid, uuid, text, text[], text, text, integer)
  to authenticated;

-- The App's own check on a scanned commit: queued here, published by one holder at a time.
create table public.scan_check_deliveries (
  scan_run_id uuid primary key references public.scan_runs(id) on delete cascade,
  repository_id uuid not null,
  -- Null for a commit shared by several pull requests.
  pr_number integer,
  generation integer not null default 1,
  state text not null default 'pending' check (state in ('pending', 'sent', 'failed')),
  reason text,
  claim uuid,
  claimed_at timestamptz,
  updated_at timestamptz not null default now()
);
create index scan_check_deliveries_due_idx
  on public.scan_check_deliveries (repository_id, updated_at) where state <> 'sent';
alter table public.scan_check_deliveries enable row level security;
revoke all on table public.scan_check_deliveries from public, anon, authenticated;
grant all on table public.scan_check_deliveries to service_role;

create function public.queue_scan_check()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status = 'completed' and new.pr_number is not null and (tg_op = 'INSERT'
    or (old.status, old.authority, old.verdict, old.is_current_trusted, old.pr_number)
      is distinct from
        (new.status, new.authority, new.verdict, new.is_current_trusted, new.pr_number)) then
    insert into public.scan_check_deliveries (scan_run_id, repository_id, pr_number)
    values (new.id, new.repository_id, new.pr_number)
    on conflict (scan_run_id) do update set state = 'pending', pr_number = excluded.pr_number,
      generation = scan_check_deliveries.generation + 1, updated_at = now();
  end if;
  return null;
end;
$$;
create trigger scan_runs_queue_check after insert or update on public.scan_runs
  for each row execute function public.queue_scan_check();

create function public.claim_scan_check(p_scan_run_id uuid, p_claim uuid)
returns jsonb
language sql security definer
set search_path = ''
as $$
  with held as (
    update public.scan_check_deliveries set claim = p_claim, claimed_at = now()
    where scan_run_id = p_scan_run_id and state <> 'sent'
      and (claim is null or claim = p_claim or claimed_at < now() - interval '2 minutes')
    returning scan_run_id, generation
  )
  select to_jsonb(run) || jsonb_build_object('generation', held.generation)
  from held join public.scan_runs as run on run.id = held.scan_run_id;
$$;

-- False when the scan changed while sending: the holder keeps the claim and sends again.
create function public.finish_scan_check(
  p_scan_run_id uuid, p_claim uuid, p_generation integer, p_state text, p_reason text,
  p_resend_review boolean
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  -- A decided review has one writer, the decision delivery: hand the check back to it. The new
  -- generation makes a send already in flight go round again instead of recording "sent".
  if p_resend_review then
    update public.scan_reviews set github_state = 'pending', github_generation = github_generation + 1,
      github_updated_at = now()
    where scan_run_id = p_scan_run_id and decision is not null and superseded_at is null;
  end if;
  update public.scan_check_deliveries set state = p_state, reason = p_reason, claim = null,
    updated_at = now()
  where scan_run_id = p_scan_run_id and claim = p_claim and generation = p_generation;
  return found;
end;
$$;

-- A retarget starts no new run, so the pull request's checks are judged again.
create function public.requeue_scan_checks(p_repository_id uuid, p_pr_number integer)
returns void
language sql security definer
set search_path = ''
as $$
  update public.scan_check_deliveries set state = 'pending', generation = generation + 1,
    updated_at = now()
  where repository_id = p_repository_id and pr_number = p_pr_number;
$$;

revoke execute on function public.queue_scan_check(), public.claim_scan_check(uuid, uuid),
  public.finish_scan_check(uuid, uuid, integer, text, text, boolean),
  public.requeue_scan_checks(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_scan_check(uuid, uuid),
  public.finish_scan_check(uuid, uuid, integer, text, text, boolean),
  public.requeue_scan_checks(uuid, integer) to service_role;

alter table public.scan_runs
  drop constraint scan_runs_advisory_reason_check,
  add constraint scan_runs_advisory_reason_check check (
    advisory_reason in ('workflow_changed', 'fork', 'workflow_only_on_branch', 'trust_off',
      'workflow_unverified_dependencies', 'base_changed')
  );

-- A commit shared by several pull requests has no pull request number, so no trigger queues it.
create function public.queue_shared_scan_check(
  p_repository_id uuid, p_provider_run_id bigint, p_run_attempt integer
)
returns void
language sql security definer
set search_path = ''
as $$
  insert into public.scan_check_deliveries (scan_run_id, repository_id)
  select id, repository_id from public.scan_runs
  where repository_id = p_repository_id and provider_run_id = p_provider_run_id
    and run_attempt = p_run_attempt and status = 'completed' and pr_number is null
  on conflict (scan_run_id) do nothing;
$$;

-- Sync and reconciliation also see a new target branch, when the webhook was missed.
create function public.requeue_retargeted_scan_checks()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform public.requeue_scan_checks(new.repository_id, new.number);
  return null;
end;
$$;
create trigger merge_requests_requeue_scan_checks after update of target_branch
  on public.merge_requests for each row
  when (old.target_branch is distinct from new.target_branch)
  execute function public.requeue_retargeted_scan_checks();
revoke execute on function public.queue_shared_scan_check(uuid, bigint, integer),
  public.requeue_retargeted_scan_checks() from public, anon, authenticated;
grant execute on function public.queue_shared_scan_check(uuid, bigint, integer) to service_role;
