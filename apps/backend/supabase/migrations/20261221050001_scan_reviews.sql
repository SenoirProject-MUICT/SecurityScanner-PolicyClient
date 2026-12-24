create table public.scan_reviews (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  repository_id uuid not null,
  workflow_path text not null,
  pr_number integer check (pr_number > 0),
  scan_run_id uuid not null references public.scan_runs(id) on delete cascade,
  content_hash text,
  policy_source text,
  policy_version text,
  policy_hash text,
  assignee_id uuid references auth.users(id) on delete set null,
  suggested_severity text check (suggested_severity in ('info', 'low', 'medium', 'high', 'critical')),
  decision text check (decision in ('safe', 'risky')),
  risk_type_keys text[] not null default '{}',
  severity text check (severity in ('info', 'low', 'medium', 'high', 'critical')),
  reason text check (char_length(reason) between 1 and 4000),
  risk_type_version integer check (risk_type_version > 0),
  revision integer not null default 0 check (revision >= 0),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_scan_run_id uuid references public.scan_runs(id) on delete set null,
  superseded_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, workspace_id),
  foreign key (repository_id, workspace_id)
    references public.repositories (id, workspace_id) on delete cascade,
  check (
    (decision is null and revision = 0 and reason is null and severity is null
      and decided_at is null and risk_type_version is null and cardinality(risk_type_keys) = 0)
    or (decision is not null and revision > 0 and reason is not null and severity is not null
      and decided_at is not null and risk_type_version is not null
      and (cardinality(risk_type_keys) > 0) = (decision = 'risky'))
  )
);

create unique index scan_reviews_active_scope_idx
  on public.scan_reviews (repository_id, workflow_path, pr_number) nulls not distinct
  where superseded_at is null;
create index scan_reviews_content_idx
  on public.scan_reviews (repository_id, pr_number, content_hash) where content_hash is not null;
create index scan_reviews_workspace_created_idx
  on public.scan_reviews (workspace_id, created_at desc, id desc);
create index scan_reviews_open_assignee_idx on public.scan_reviews (workspace_id, assignee_id)
  where decision is null and superseded_at is null;
create index scan_reviews_scan_idx on public.scan_reviews (scan_run_id);
create index scan_reviews_decision_scan_idx on public.scan_reviews (decision_scan_run_id)
  where decision_scan_run_id is not null;

create table public.scan_review_events (
  id bigint generated always as identity primary key,
  review_id uuid not null,
  workspace_id uuid not null,
  scan_run_id uuid references public.scan_runs(id) on delete set null,
  kind text not null check (
    kind in ('assigned', 'taken', 'reassigned', 'carried_over', 'superseded', 'completed', 'edited')
  ),
  actor_id uuid references auth.users(id) on delete set null,
  details jsonb not null check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now(),
  foreign key (review_id, workspace_id) references public.scan_reviews (id, workspace_id) on delete cascade
);

create index scan_review_events_review_idx on public.scan_review_events (review_id, id);
create index scan_review_events_scan_idx on public.scan_review_events (scan_run_id)
  where scan_run_id is not null;
create index scan_review_decision_events_idx on public.scan_review_events (workspace_id, id)
  where kind in ('completed', 'edited');

comment on table public.scan_review_events is
  'Append-only while the review exists. Training capture consumes completed and edited events, deduplicates by event ID, and upserts by review ID and revision. scan_run_id references the evidence originally decided.';

alter table public.scan_reviews enable row level security;
alter table public.scan_review_events enable row level security;

revoke all on public.scan_reviews, public.scan_review_events
  from public, anon, authenticated, service_role;
grant select on public.scan_reviews, public.scan_review_events to authenticated, service_role;

create policy scan_reviews_read on public.scan_reviews
  for select to authenticated using (public.can_review_scans(workspace_id));
create policy scan_review_events_read on public.scan_review_events
  for select to authenticated using (public.can_review_scans(workspace_id));

create index scan_runs_current_review_scope_idx on public.scan_runs
  (repository_id, workflow_path, pr_number, completed_at desc nulls last, provider_run_id desc, run_attempt desc)
  where is_current_trusted and authority = 'trusted' and status = 'completed';

create function public.log_scan_review_assignment(
  p_review public.scan_reviews, p_previous_assignee uuid, p_actor uuid, p_kind text
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  event_id bigint;
begin
  insert into public.scan_review_events (review_id, workspace_id, scan_run_id, kind, actor_id, details)
  values (p_review.id, p_review.workspace_id, p_review.scan_run_id, p_kind, p_actor,
    jsonb_build_object('previous_assignee_id', p_previous_assignee, 'assignee_id', p_review.assignee_id))
  returning id into event_id;

  -- Use the notifications feed and personal workspace preference in the assignment transaction.
  if p_review.assignee_id is not null and not exists (
    select 1 from public.user_notification_preferences
    where user_id = p_review.assignee_id and not workspace_enabled
  ) then
    insert into public.notifications (
      user_id, workspace_id, category, type, title, link, actor_id, data, dedupe_key
    )
    values (
      p_review.assignee_id, p_review.workspace_id, 'workspace', 'workspace.scan_review_assigned',
      'A security review was assigned to you',
      format('/%s', p_review.workspace_id), p_actor,
      jsonb_build_object('review_id', p_review.id),
      format('scan-review-assignment:%s', event_id)
    );
  end if;
end;
$$;

create function public.reconcile_scan_review_scope(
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
      );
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

create function public.sync_scan_review()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- B2 calculates trusted-current in a single UPDATE. AFTER triggers see all its changed rows.
  if tg_op = 'INSERT' then
    if new.is_current_trusted and new.authority = 'trusted' and new.status = 'completed' then
      perform public.reconcile_scan_review_scope(
        new.workspace_id, new.repository_id, new.workflow_path, new.pr_number
      );
    end if;
  elsif (old.is_current_trusted or new.is_current_trusted)
    and (old.is_current_trusted, old.authority, old.status, old.verdict,
        old.content_hash, old.policy_source, old.policy_version, old.policy_hash, old.completed_at)
      is distinct from (new.is_current_trusted, new.authority, new.status, new.verdict,
        new.content_hash, new.policy_source, new.policy_version, new.policy_hash, new.completed_at) then
    perform public.reconcile_scan_review_scope(
      new.workspace_id, new.repository_id, new.workflow_path, new.pr_number
    );
  end if;
  return new;
end;
$$;

create trigger scan_runs_sync_review
after insert or update on public.scan_runs
for each row execute function public.sync_scan_review();

-- Existing trusted-current results enter the same lifecycle as a fresh import.
do $$
declare
  scope record;
begin
  for scope in
    select distinct workspace_id, repository_id, workflow_path, pr_number
    from public.scan_runs where is_current_trusted and authority = 'trusted' and status = 'completed'
      and verdict = 'review'
    order by workspace_id, repository_id, workflow_path, pr_number
  loop
    perform public.reconcile_scan_review_scope(
      scope.workspace_id, scope.repository_id, scope.workflow_path, scope.pr_number
    );
  end loop;
end;
$$;

create function public.lock_scan_review(p_workspace_id uuid, p_review_id uuid)
returns public.scan_reviews
language plpgsql
set search_path = ''
as $$
declare
  item public.scan_reviews;
begin
  if not public.can_review_scans(p_workspace_id) then
    raise exception 'Only security admins and owners can access security reviews.' using errcode = 'PT403';
  end if;

  -- Match scan import's lock order, including when a linked repository is moved or deleted.
  perform 1 from public.repositories repo
  join public.scan_reviews review on review.repository_id = repo.id and review.workspace_id = repo.workspace_id
  where review.id = p_review_id and review.workspace_id = p_workspace_id
  for update of repo;

  perform 1 from public.scan_risk_catalogues where workspace_id = p_workspace_id for no key update;
  if not public.can_review_scans(p_workspace_id) then
    raise exception 'Only security admins and owners can access security reviews.' using errcode = 'PT403';
  end if;

  select * into item from public.scan_reviews where id = p_review_id and workspace_id = p_workspace_id;
  if not found then
    raise exception 'Scan review not found.' using errcode = 'PT404';
  end if;
  return item;
end;
$$;

create function public.assign_scan_review(p_workspace_id uuid, p_review_id uuid, p_assignee_id uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  assignee uuid := coalesce(p_assignee_id, actor);
  item public.scan_reviews;
  previous_assignee uuid;
begin
  item := public.lock_scan_review(p_workspace_id, p_review_id);
  if item.decision is not null or item.superseded_at is not null then
    raise exception 'This review is closed.' using errcode = 'PT409';
  end if;
  if not exists (
    select 1 from public.workspace_memberships
    where workspace_id = p_workspace_id and user_id = assignee and status = 'active'
      and role in ('owner', 'security_admin')
  ) then
    raise exception 'Choose an active security admin or owner in this workspace.' using errcode = 'PT422';
  end if;
  if item.assignee_id is not distinct from assignee then
    return to_jsonb(item);
  end if;

  previous_assignee := item.assignee_id;
  update public.scan_reviews set assignee_id = assignee where id = item.id returning * into item;
  perform public.log_scan_review_assignment(
    item, previous_assignee, actor, case when p_assignee_id is null then 'taken' else 'reassigned' end
  );
  return to_jsonb(item);
end;
$$;

create function public.save_scan_review_decision(
  p_workspace_id uuid, p_review_id uuid, p_decision text, p_risk_type_keys text[],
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
    decision_scan_run_id = case when completion_kind = 'completed' then item.scan_run_id
      else item.decision_scan_run_id end
  where id = item.id returning * into item;

  insert into public.scan_review_events (review_id, workspace_id, scan_run_id, kind, actor_id, details)
  values (item.id, p_workspace_id, item.decision_scan_run_id, completion_kind, actor,
    jsonb_build_object('revision', item.revision, 'decision', item.decision,
      'risk_type_keys', item.risk_type_keys, 'severity', item.severity, 'reason', item.reason,
      'risk_type_version', item.risk_type_version));
  return to_jsonb(item);
end;
$$;

revoke execute on function public.log_scan_review_assignment(public.scan_reviews, uuid, uuid, text),
  public.reconcile_scan_review_scope(uuid, uuid, text, integer), public.sync_scan_review(),
  public.lock_scan_review(uuid, uuid), public.assign_scan_review(uuid, uuid, uuid),
  public.save_scan_review_decision(uuid, uuid, text, text[], text, text, integer)
  from public, anon, authenticated;
grant execute on function public.assign_scan_review(uuid, uuid, uuid),
  public.save_scan_review_decision(uuid, uuid, text, text[], text, text, integer) to authenticated;
