-- Scanner setup (B7): the platform's list of scanner versions and the setup pull requests Policy Desk opens.

-- The version list is kept by the Platform owner, through change_scanner_version below.
alter table public.scanner_versions
  add column notes text check (notes is null or char_length(notes) <= 280);

-- The one version published today. is_default marks the version the wizard offers first ("latest").
insert into public.scanner_versions (version, pinned_sha, is_default, notes)
values ('4f5514d', '4f5514d471f1c9ced8b274c519b7f695f45acd5c', true, 'First published scanner version.')
on conflict do nothing;

alter table public.platform_audit_log drop constraint platform_audit_log_area_check;
alter table public.platform_audit_log add constraint platform_audit_log_area_check
  check (area in ('update', 'github', 'limits', 'flags', 'maintenance', 'owner', 'scanner'));

-- One call, one transaction, owner-checked, audited. The default version is swapped inside the call so
-- the one-default index is never violated and a repository never sees zero defaults.
create function public.change_scanner_version(
  p_actor uuid,
  p_action text,
  p_version text,
  p_sha text default null,
  p_notes text default null,
  p_make_default boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  current_row public.scanner_versions;
  result public.scanner_versions;
  any_default boolean;
begin
  perform 1 from public.platform_setup where singleton and owner_id = p_actor for update;
  if not found then return null; end if;
  if p_action not in ('create', 'update', 'delete') then raise exception 'Invalid action'; end if;
  lock table public.scanner_versions in share row exclusive mode;
  select * into current_row from public.scanner_versions where version = p_version;

  if p_action = 'create' then
    if found then raise exception 'Version exists' using errcode = '23505'; end if;
    select exists (select 1 from public.scanner_versions where is_default) into any_default;
    insert into public.scanner_versions (version, pinned_sha, notes, is_default)
    values (p_version, p_sha, p_notes, false) returning * into result;
    if p_make_default or not any_default then
      update public.scanner_versions set is_default = false where is_default;
      update public.scanner_versions set is_default = true where version = p_version
        returning * into result;
    end if;
  elsif current_row.version is null then
    return jsonb_build_object('missing', true);
  elsif p_action = 'update' then
    if p_make_default then
      update public.scanner_versions set is_default = false where is_default;
      update public.scanner_versions set is_default = true where version = p_version;
    end if;
    update public.scanner_versions set notes = coalesce(p_notes, notes) where version = p_version
      returning * into result;
  else
    if current_row.is_default then
      raise exception 'The default version cannot be removed' using errcode = 'P0001';
    end if;
    delete from public.scanner_versions where version = p_version returning * into result;
  end if;

  insert into public.platform_audit_log (actor_id, actor_name, area, action, before, after)
  values (
    p_actor, public.platform_account_name(p_actor), 'scanner', 'scanner_version.' || p_action,
    case when current_row.version is not null then to_jsonb(current_row) end,
    case when p_action <> 'delete' then to_jsonb(result) end
  );
  return to_jsonb(result);
end;
$$;
revoke all on function public.change_scanner_version(uuid, text, text, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.change_scanner_version(uuid, text, text, text, text, boolean)
  to service_role;

-- Setup pull requests Policy Desk opened. The partial unique index keeps one active request per repository,
-- which makes "open the setup PR" safe to repeat; the row also says who opened it and with which version.
create table public.scanner_setup_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  repository_id uuid not null,
  -- pending: the request is claimed and GitHub is being called, so the pull request is not known yet.
  pr_number integer check (pr_number > 0),
  pr_url text check (pr_url ~ '^https://'),
  branch text not null check (btrim(branch) <> ''),
  scanner_version text not null references public.scanner_versions(version) on delete restrict,
  mode text not null check (mode in ('pr', 'full-scan')),
  state text not null default 'pending' check (state in ('pending', 'open', 'merged', 'closed')),
  opened_by uuid,
  opened_by_name text check (opened_by_name is null or char_length(opened_by_name) <= 120),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint scanner_setup_requests_repository_fkey foreign key (repository_id, workspace_id)
    references public.repositories (id, workspace_id) on delete cascade,
  constraint scanner_setup_requests_pr_unique unique (repository_id, pr_number),
  constraint scanner_setup_requests_pr_known check (
    (state = 'pending') = (pr_number is null) and (pr_number is null) = (pr_url is null)
  )
);

create unique index scanner_setup_requests_one_active_idx
  on public.scanner_setup_requests (repository_id) where state in ('pending', 'open');
create index scanner_setup_requests_version_idx on public.scanner_setup_requests (scanner_version);

alter table public.scanner_setup_requests enable row level security;
revoke all on public.scanner_setup_requests from public, anon, authenticated;
grant select on public.scanner_setup_requests to authenticated;
grant select, insert, update, delete on public.scanner_setup_requests to service_role;

create policy "Workspace members can read scanner setup requests"
  on public.scanner_setup_requests for select to authenticated
  using (exists (
    select 1 from public.workspace_memberships membership
    where membership.workspace_id = scanner_setup_requests.workspace_id
      and membership.user_id = (select auth.uid())
      and membership.status = 'active'
  ));

-- A repository that moves to another workspace must not carry setup history into it.
create or replace function public.clear_scanner_data_on_repository_transfer()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  delete from public.scan_reconciliation_claims where repository_id = old.id;
  delete from public.scan_runs where repository_id = old.id;
  delete from public.scanner_setup_requests where repository_id = old.id;
  delete from public.repository_scanner_settings where repository_id = old.id;
  return new;
end;
$$;

-- Opening a request and storing the status link happen together: if either fails, neither is kept, so the
-- repository status never misses an open setup pull request.
create function public.open_scanner_setup_request(
  p_request uuid, p_number integer, p_url text, p_branch text
) returns public.scanner_setup_requests
language plpgsql security definer set search_path = '' as $$
declare
  saved public.scanner_setup_requests;
begin
  update public.scanner_setup_requests
    set state = 'open', pr_number = p_number, pr_url = p_url, branch = p_branch
    where id = p_request and state = 'pending'
    returning * into saved;
  if not found then
    raise exception 'The setup request is not pending' using errcode = 'P0002';
  end if;
  insert into public.repository_scanner_settings (repository_id, setup_pr_url)
  values (saved.repository_id, p_url)
  on conflict (repository_id) do update set setup_pr_url = excluded.setup_pr_url;
  return saved;
end;
$$;
revoke all on function public.open_scanner_setup_request(uuid, integer, text, text)
  from public, anon, authenticated;
grant execute on function public.open_scanner_setup_request(uuid, integer, text, text)
  to service_role;
