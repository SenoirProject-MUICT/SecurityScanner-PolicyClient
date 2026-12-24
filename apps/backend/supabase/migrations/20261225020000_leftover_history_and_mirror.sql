-- A disconnect deletes the pull request copies. Scan history explains an untrusted scan by when its
-- pull request was opened, so that time is kept on the scan like the title. It only picks the words.
alter table public.scan_runs add column pr_opened_at timestamptz;

create or replace function public.keep_pull_request_title()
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
    update public.scan_runs set pr_title = old.title, pr_opened_at = old.provider_created_at
    where repository_id = old.repository_id and pr_number = old.number;
    update public.scan_reviews set pr_title = old.title
    where repository_id = old.repository_id and pr_number = old.number;
  end if;
  return old;
end;
$$;

-- A sync's listing can be older than a repository's move to another workspace's account.
drop function public.mirror_connection_repositories(uuid, uuid, jsonb);

create function public.mirror_connection_repositories(
  p_connection_id uuid, p_workspace_id uuid, p_repositories jsonb,
  p_detach_elsewhere bigint[] default '{}'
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
  held bigint[];
  removed bigint[];
begin
  -- Held until commit: a disconnect of this connection waits, and so does a claim that replaces it.
  perform 1 from public.repository_connections
  where id = p_connection_id and workspace_id = p_workspace_id
  for no key update;
  if not found then
    return jsonb_build_object(
      'repositories', '[]'::jsonb, 'disconnected', '[]'::jsonb, 'held', '[]'::jsonb
    );
  end if;

  -- Detached from another workspace only when GitHub was asked again after finding it there.
  with gone as (
    update public.repositories set connection_id = null
    where provider = 'github' and provider_repository_id = any (listed)
      and provider_repository_id = any (p_detach_elsewhere)
      and workspace_id <> p_workspace_id and connection_id is not null
    returning provider_repository_id
  )
  select coalesce(array_agg(provider_repository_id), '{}') into moved from gone;

  -- Still connected elsewhere: left alone here, and reported so the caller can ask GitHub.
  held := array(
    select provider_repository_id from public.repositories
    where provider = 'github' and provider_repository_id = any (listed)
      and workspace_id <> p_workspace_id and connection_id is not null
  );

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
    where r.provider_repository_id <> all (held)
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

  return jsonb_build_object(
    'repositories', saved, 'disconnected', to_jsonb(moved || removed), 'held', to_jsonb(held)
  );
end;
$$;

revoke execute on function public.mirror_connection_repositories(uuid, uuid, jsonb, bigint[])
  from public, anon, authenticated;
grant execute on function public.mirror_connection_repositories(uuid, uuid, jsonb, bigint[])
  to service_role;
