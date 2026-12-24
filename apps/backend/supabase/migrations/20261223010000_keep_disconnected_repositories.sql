-- Losing GitHub access no longer deletes a repository's scans and reviews.
--
-- A repository row without a connection is "disconnected": it stays in the workspace that recorded it,
-- read-only, until the same workspace connects the same GitHub repository again. Every way of losing
-- access ends in connection_id becoming null (disconnect, uninstall and claim replacement through the
-- foreign key; removal from the installation and a move to another owner through the sync), so one
-- trigger does what each needs. Deleting a workspace still removes everything.
--
-- Apply this, then restart the API at once. Until then the old API cannot save repositories during an
-- import (the unique constraint it names is gone). That save fails before it changes anything, and the
-- next sync by the new API imports what was missed.

alter table public.repositories
  alter column connection_id drop not null,
  add column disconnected_at timestamptz,
  -- The link choice to restore when the repository comes back.
  add column relink_on_return boolean not null default true,
  -- What the history pages say about the gap: the account the row is or was connected under, why it
  -- went, and when the last gap began and ended.
  add column account_login text,
  add column disconnected_reason text
    check (disconnected_reason in ('account_disconnected', 'repository_removed')),
  add column last_gap_started_at timestamptz,
  add column last_gap_ended_at timestamptz,
  drop constraint repositories_connection_id_fkey,
  add constraint repositories_connection_id_fkey foreign key (connection_id)
    references public.repository_connections (id) on delete set null,
  add constraint repositories_disconnected_check check (
    (connection_id is null) = (disconnected_at is not null) and (connection_id is not null or not is_linked)
  ),
  drop constraint repositories_provider_repository_unique,
  -- One record per workspace, so another workspace gets its own and never takes over this one.
  add constraint repositories_workspace_provider_repository_unique
    unique (workspace_id, provider, provider_repository_id);

update public.repositories as repo set account_login = connection.account_login
from public.repository_connections as connection where connection.id = repo.connection_id;

-- A pull request's title outlives its copy, on the scans and reviews that name it.
alter table public.scan_runs add column pr_title text;
alter table public.scan_reviews add column pr_title text;

-- Only one workspace at a time is connected to a GitHub repository.
create unique index repositories_connected_provider_repository_idx
  on public.repositories (provider, provider_repository_id) where connection_id is not null;
create index repositories_connection_idx on public.repositories (connection_id);

-- A row never changes workspace now, so nothing has to be erased when a repository moves.
drop trigger repositories_clear_scanner_data_before_transfer on public.repositories;
drop function public.clear_scanner_data_on_repository_transfer();

create function public.keep_repository_in_its_workspace()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'A repository record cannot move to another workspace.' using errcode = 'PT409';
end;
$$;
create trigger repositories_keep_workspace
  before update of workspace_id on public.repositories
  for each row when (old.workspace_id is distinct from new.workspace_id)
  execute function public.keep_repository_in_its_workspace();

create function public.mark_repository_connection()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.connection_id is null and old.connection_id is not null then
    new.disconnected_at := now();
    -- A deleted connection (disconnect, uninstall, replaced installation) is already gone here.
    new.disconnected_reason := case when exists (
      select 1 from public.repository_connections where id = old.connection_id
    ) then 'repository_removed' else 'account_disconnected' end;
    new.relink_on_return := old.is_linked;
    new.is_linked := false;
    new.sync_status := 'idle';
    new.sync_error := null;
    new.last_synced_at := null;
    new.updated_at := now();
  elsif new.connection_id is not null then
    new.account_login := (
      select account_login from public.repository_connections where id = new.connection_id
    );
    if tg_op = 'UPDATE' and old.connection_id is null then
      new.last_gap_started_at := old.disconnected_at;
      new.last_gap_ended_at := now();
      new.disconnected_at := null;
      new.disconnected_reason := null;
      new.is_linked := old.relink_on_return;
    end if;
  end if;
  return new;
end;
$$;
create trigger repositories_mark_connection
  before insert or update of connection_id on public.repositories
  for each row execute function public.mark_repository_connection();

create function public.close_disconnected_repository()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- A workspace being deleted takes these rows with it.
  if not exists (select 1 from public.workspaces where id = new.workspace_id) then
    return null;
  end if;
  -- Pull request copies and their diffs are source code: open ones are imported again on return.
  delete from public.merge_requests where repository_id = new.id;
  delete from public.scanner_setup_requests where repository_id = new.id;
  delete from public.scan_reconciliation_claims where repository_id = new.id;
  -- Queued work is stopped. A send already under way still records what really happened.
  update public.scan_check_deliveries set state = 'failed',
    reason = 'Reconnect GitHub for this repository.', updated_at = now()
  where repository_id = new.id and state = 'pending';
  update public.scan_reviews set github_state = 'failed', github_code = 'not_connected',
    github_reason = 'Reconnect GitHub for this repository, then try again.', github_updated_at = now()
  where repository_id = new.id
    and (github_state = 'pending' or (github_state = 'failed' and github_code = 'github_unavailable'));
  return null;
end;
$$;
create trigger repositories_close_disconnected
  after update of connection_id on public.repositories
  for each row when (old.connection_id is not null and new.connection_id is null)
  execute function public.close_disconnected_repository();

-- This API never deletes a connected repository's record. The one it replaces does, for a repository
-- removed from the installation, and would take its history with it until the new one is running.
create function public.keep_connected_repository_history()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.workspaces where id = old.workspace_id)
    and exists (select 1 from public.scan_runs where repository_id = old.id) then
    raise exception 'Disconnect this repository before deleting its history.' using errcode = 'PT409';
  end if;
  return old;
end;
$$;
create trigger repositories_keep_connected_history
  before delete on public.repositories
  for each row when (old.connection_id is not null)
  execute function public.keep_connected_repository_history();

-- Every way a pull request copy is deleted (a disconnect, or unticking the repository) keeps its title.
create function public.keep_pull_request_title()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- Not when the repository or workspace itself is going: its scans go with it.
  if exists (
    select 1 from public.repositories as repo
    join public.workspaces as workspace on workspace.id = repo.workspace_id
    where repo.id = old.repository_id
  ) then
    update public.scan_runs set pr_title = old.title
    where repository_id = old.repository_id and pr_number = old.number;
    update public.scan_reviews set pr_title = old.title
    where repository_id = old.repository_id and pr_number = old.number;
  end if;
  return old;
end;
$$;
create trigger merge_requests_keep_title
  before delete on public.merge_requests
  for each row execute function public.keep_pull_request_title();

-- Nothing new is written for a disconnected repository, whoever asks: an import or a settings edit that
-- was already running when the connection went away included. The lock makes a concurrent disconnect wait.
create function public.refuse_disconnected_repository_write()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  disconnected boolean;
begin
  select connection_id is null into disconnected
  from public.repositories where id = new.repository_id for no key update;
  if disconnected then
    raise exception 'This repository is disconnected from GitHub, so it is read-only. Reconnect it to make changes.'
      using errcode = 'PT409';
  end if;
  return null;
end;
$$;
-- After the row, so row-level security has already decided who may hear the answer.
create trigger merge_requests_refuse_disconnected
  after insert on public.merge_requests
  for each row execute function public.refuse_disconnected_repository_write();
create trigger repository_scanner_settings_refuse_disconnected
  after insert or update on public.repository_scanner_settings
  for each row execute function public.refuse_disconnected_repository_write();
create trigger scanner_setup_requests_refuse_disconnected
  after insert or update on public.scanner_setup_requests
  for each row execute function public.refuse_disconnected_repository_write();

revoke execute on function public.keep_repository_in_its_workspace(), public.mark_repository_connection(),
  public.close_disconnected_repository(), public.keep_pull_request_title(),
  public.refuse_disconnected_repository_write(), public.keep_connected_repository_history()
  from public, anon, authenticated;

-- Queued work of a disconnected repository cannot be picked up.
create or replace function public.claim_scan_review_delivery(p_review_id uuid, p_claim uuid)
returns jsonb
language sql security definer
set search_path = ''
as $$
  update public.scan_reviews as review set github_claim = p_claim, github_claimed_at = now()
  where review.id = p_review_id and review.decision is not null and (review.github_state = 'pending'
      or (review.github_state = 'failed' and review.github_code = 'github_unavailable'))
    and (review.github_claim is null or review.github_claim = p_claim
      or review.github_claimed_at < now() - interval '5 minutes')
    and exists (
      select 1 from public.repositories as repo
      where repo.id = review.repository_id and repo.connection_id is not null
    )
  returning to_jsonb(review);
$$;

create or replace function public.claim_scan_check(p_scan_run_id uuid, p_claim uuid)
returns jsonb
language sql security definer
set search_path = ''
as $$
  with held as (
    update public.scan_check_deliveries as delivery set claim = p_claim, claimed_at = now()
    where scan_run_id = p_scan_run_id and state <> 'sent'
      and (claim is null or claim = p_claim or claimed_at < now() - interval '2 minutes')
      and exists (
        select 1 from public.repositories as repo
        where repo.id = delivery.repository_id and repo.connection_id is not null
      )
    returning scan_run_id, generation
  )
  select to_jsonb(run) || jsonb_build_object('generation', held.generation)
  from held join public.scan_runs as run on run.id = held.scan_run_id;
$$;

-- Deciding, assigning and sending again are refused for a disconnected repository. Reading whether
-- someone may approve is not a change, so it says so with p_for_change.
drop function public.lock_scan_review(uuid, uuid);

create function public.lock_scan_review(
  p_workspace_id uuid, p_review_id uuid, p_for_change boolean default true
)
returns public.scan_reviews
language plpgsql
set search_path = ''
as $$
declare
  item public.scan_reviews;
  disconnected boolean;
begin
  if not public.can_review_scans(p_workspace_id) then
    raise exception 'Only security admins and owners can access security reviews.' using errcode = 'PT403';
  end if;

  -- Match scan import's lock order. Once a disconnect in progress commits, this reads its result.
  select repo.connection_id is null into disconnected from public.repositories repo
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
  if p_for_change and disconnected then
    raise exception 'This repository is disconnected from GitHub, so its reviews are read-only. Reconnect it to make changes.'
      using errcode = 'PT409';
  end if;
  return item;
end;
$$;
revoke execute on function public.lock_scan_review(uuid, uuid, boolean) from public, anon, authenticated;

create or replace function public.scan_review_approval(p_workspace_id uuid, p_review_id uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  item public.scan_reviews;
  blocker text;
begin
  item := public.lock_scan_review(p_workspace_id, p_review_id, false);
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

-- Automatic assignment counts open reviews: those on hold are not anyone's load.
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
      -- On hold: nothing can be decided for a disconnected repository.
      and exists (
        select 1 from public.repositories as repo
        where repo.id = review.repository_id and repo.connection_id is not null
      )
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

-- One transaction for everything a sync changes, and only while its connection still exists.
-- A sync works from a list of connections read earlier: by its turn, one can be disconnected and
-- its installation connected by another workspace, whose repositories must not be touched.
create function public.mirror_connection_repositories(
  p_connection_id uuid, p_workspace_id uuid, p_repositories jsonb
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  listed bigint[] := array(
    select (item ->> 'provider_repository_id')::bigint
    from jsonb_array_elements(p_repositories) item
  );
  saved jsonb;
  moved bigint[];
  removed bigint[];
begin
  -- Held until commit: a disconnect of this connection waits, and so does a claim that replaces it.
  perform 1 from public.repository_connections
  where id = p_connection_id and workspace_id = p_workspace_id
  for no key update;
  if not found then
    return jsonb_build_object('repositories', '[]'::jsonb, 'disconnected', '[]'::jsonb);
  end if;

  -- Listed by this installation now, so it moved away from whichever workspace had it.
  with gone as (
    update public.repositories set connection_id = null
    where provider = 'github' and provider_repository_id = any (listed)
      and workspace_id <> p_workspace_id and connection_id is not null
    returning provider_repository_id
  )
  select coalesce(array_agg(provider_repository_id), '{}') into moved from gone;

  -- is_linked is for new rows only: a known row keeps its own choice.
  with upserted as (
    insert into public.repositories as repo (
      workspace_id, connection_id, provider, provider_repository_id, owner, name, full_name,
      html_url, default_branch, is_private, description, language, stargazers_count, forks_count,
      visibility, provider_updated_at, is_linked, updated_at
    )
    select p_workspace_id, p_connection_id, 'github', r.provider_repository_id, r.owner, r.name,
      r.full_name, r.html_url, r.default_branch, r.is_private, r.description, r.language,
      r.stargazers_count, r.forks_count, r.visibility, r.provider_updated_at, r.is_linked, now()
    from jsonb_to_recordset(p_repositories) as r(
      provider_repository_id bigint, owner text, name text, full_name text, html_url text,
      default_branch text, is_private boolean, description text, language text,
      stargazers_count integer, forks_count integer, visibility text,
      provider_updated_at timestamptz, is_linked boolean
    )
    on conflict (workspace_id, provider, provider_repository_id) do update set
      connection_id = excluded.connection_id, owner = excluded.owner, name = excluded.name,
      full_name = excluded.full_name, html_url = excluded.html_url,
      default_branch = excluded.default_branch, is_private = excluded.is_private,
      description = excluded.description, language = excluded.language,
      stargazers_count = excluded.stargazers_count, forks_count = excluded.forks_count,
      visibility = excluded.visibility, provider_updated_at = excluded.provider_updated_at,
      updated_at = excluded.updated_at
    returning repo.*
  )
  select coalesce(jsonb_agg(to_jsonb(upserted)), '[]'::jsonb) into saved from upserted;

  with gone as (
    update public.repositories set connection_id = null
    where connection_id = p_connection_id and workspace_id = p_workspace_id
      and provider_repository_id <> all (listed)
    returning provider_repository_id
  )
  select coalesce(array_agg(provider_repository_id), '{}') into removed from gone;

  return jsonb_build_object('repositories', saved, 'disconnected', to_jsonb(moved || removed));
end;
$$;

revoke execute on function public.mirror_connection_repositories(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.mirror_connection_repositories(uuid, uuid, jsonb)
  to service_role;

-- A reconnect imports only the open pull requests. Recalculating the whole repository then would
-- treat every scan without a copy as current again, rewriting kept history and queueing its checks.
create or replace function public.attach_scans_to_pull_request()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.head_sha is not distinct from new.head_sha then
    return new;
  end if;
  perform 1 from public.repositories where id = new.repository_id for update;
  update public.scan_runs set merge_request_id = new.id
  where repository_id = new.repository_id and workspace_id = new.workspace_id
    and pr_number = new.number and merge_request_id is null;
  -- Only results this pull request's scans take part in can change.
  perform public.update_scan_current(new.repository_id, touched.head_sha, touched.workflow_path)
  from (
    select distinct head_sha, workflow_path from public.scan_runs
    where repository_id = new.repository_id and merge_request_id = new.id
  ) touched;
  return new;
end;
$$;
