-- The workspace owner can permanently delete what a disconnected repository kept.
--
-- Everything kept about a repository hangs off its row, so deleting that one row is the whole delete:
-- its pull request copies, scans (with their files, findings and checks), reviews (with their events),
-- pull request authors, setup requests, claims and scanner settings. Training samples carry copies and
-- no foreign keys, so they stay under their own retention rules, as do policies and notifications.
-- Connecting the same GitHub repository again makes a new row, which starts fresh.
--
-- Apply this before the API that calls it. The previous API ignores both new objects.

-- Who deleted which repository, and when, so old links can say so. Only the function below writes it.
create table public.repository_history_deletions (
  -- The deleted row's id, so not a foreign key. It also makes a second record impossible.
  repository_id uuid primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  repository_name text not null,
  repository_full_name text not null,
  provider text not null,
  provider_repository_id bigint not null,
  -- A review's address does not name its repository. Not granted to anyone signed in: its length
  -- is the number of reviews, which not every member is shown.
  review_ids uuid[] not null default '{}',
  -- Neither a foreign key nor looked up later: the record outlives the account.
  deleted_by uuid not null,
  deleted_by_name text,
  deleted_at timestamptz not null default now()
);
create index repository_history_deletions_workspace_idx
  on public.repository_history_deletions (workspace_id);

alter table public.repository_history_deletions enable row level security;
revoke all on table public.repository_history_deletions
  from public, anon, authenticated, service_role;
grant select (repository_id, workspace_id, repository_name, deleted_by_name, deleted_at)
  on table public.repository_history_deletions to authenticated;
grant select on table public.repository_history_deletions to service_role;
create policy "Workspace members can read history deletions" on public.repository_history_deletions
  for select to authenticated using (
    exists (
      select 1 from public.workspace_memberships membership
      where membership.workspace_id = repository_history_deletions.workspace_id
        and membership.user_id = (select auth.uid())
        and membership.status = 'active'
    )
  );

-- Runs as the caller's identity (auth.uid), one repository a call. A reconnect or an import under way
-- holds the repository row, so it finishes first and is then seen; one that comes later waits.
create function public.delete_repository_history(
  p_workspace_id uuid, p_repository_id uuid, p_name text
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  repo public.repositories;
  deletion public.repository_history_deletions;
  already boolean;
begin
  -- The role held now. The lock makes a transfer of ownership wait, or be seen.
  perform 1 from public.workspace_memberships
  where workspace_id = p_workspace_id and user_id = (select auth.uid())
    and status = 'active' and role = 'owner'
  for share;
  if not found then
    raise exception 'Only the workspace owner can delete a repository''s history.'
      using errcode = 'PT403';
  end if;

  select * into repo from public.repositories
  where id = p_repository_id and workspace_id = p_workspace_id
  for update;
  already := not found;

  if already then
    select * into deletion from public.repository_history_deletions
    where repository_id = p_repository_id and workspace_id = p_workspace_id;
    if not found then
      raise exception 'Repository not found.' using errcode = 'PT404';
    end if;
  else
    if repo.connection_id is not null then
      raise exception 'This repository is connected again, so nothing was deleted.'
        using errcode = 'PT409';
    end if;
    if p_name is distinct from repo.name then
      raise exception 'Type the repository name exactly to confirm.' using errcode = 'PT422';
    end if;
    insert into public.repository_history_deletions (
      repository_id, workspace_id, repository_name, repository_full_name, provider,
      provider_repository_id, review_ids, deleted_by, deleted_by_name
    ) values (
      repo.id, repo.workspace_id, repo.name, repo.full_name, repo.provider,
      repo.provider_repository_id,
      array(select id from public.scan_reviews where repository_id = repo.id),
      (select auth.uid()),
      (select display_name from public.profiles where id = (select auth.uid()))
    )
    returning * into deletion;
    delete from public.repositories where id = repo.id;
  end if;

  return jsonb_build_object(
    'repository_id', deletion.repository_id,
    'repository_name', deletion.repository_name,
    'deleted_by_name', deletion.deleted_by_name,
    'deleted_at', deletion.deleted_at,
    'already_deleted', already
  );
end;
$$;

revoke execute on function public.delete_repository_history(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.delete_repository_history(uuid, uuid, text) to authenticated;

-- The record a deleted review's old link needs, for a member of that workspace; otherwise null.
create function public.review_history_deletion(p_workspace_id uuid, p_review_id uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'repository_name', deletion.repository_name,
    'deleted_by_name', deletion.deleted_by_name,
    'deleted_at', deletion.deleted_at
  )
  from public.repository_history_deletions deletion
  where deletion.workspace_id = p_workspace_id
    and p_review_id = any (deletion.review_ids)
    and exists (
      select 1 from public.workspace_memberships membership
      where membership.workspace_id = p_workspace_id
        and membership.user_id = (select auth.uid())
        and membership.status = 'active'
    )
$$;

revoke execute on function public.review_history_deletion(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.review_history_deletion(uuid, uuid) to authenticated;
