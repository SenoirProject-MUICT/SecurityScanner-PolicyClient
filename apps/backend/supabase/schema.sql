-- Policy Desk database baseline. Deploy changes through versioned files in supabase/migrations.

-- Workspace and membership data. Provisioning, authorization decisions, and
-- role-driven workflows are implemented in the application.
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspace_memberships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  email text,
  display_name text not null default '',
  role text not null default 'reviewer' check (role in ('owner', 'security_admin', 'reviewer')),
  status text not null default 'active' check (status in ('active', 'invited', 'disabled')),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint workspace_memberships_user_unique unique (workspace_id, user_id)
);

alter table public.workspace_memberships alter column user_id drop not null;
alter table public.workspace_memberships add column if not exists email text;
alter table public.workspace_memberships add column if not exists display_name text not null default '';
alter table public.workspace_memberships add column if not exists invited_by uuid references auth.users(id) on delete set null;
alter table public.workspace_memberships drop constraint if exists workspace_memberships_status_check;
alter table public.workspace_memberships add constraint workspace_memberships_status_check
  check (status in ('active', 'invited', 'disabled'));
update public.workspace_memberships membership
set email = users.email,
    display_name = coalesce(nullif(users.raw_user_meta_data ->> 'full_name', ''), nullif(users.raw_user_meta_data ->> 'name', ''), split_part(users.email, '@', 1))
from auth.users users
where membership.user_id = users.id and membership.email is null;

create index if not exists workspace_memberships_user_status_idx
  on public.workspace_memberships (user_id, status, is_default desc);
create unique index if not exists workspace_memberships_one_default_per_user_idx
  on public.workspace_memberships (user_id) where is_default and status = 'active';
create unique index if not exists workspace_memberships_workspace_email_unique_idx
  on public.workspace_memberships (workspace_id, lower(email)) where email is not null;

update public.workspace_memberships
set email = lower(email)
where email is not null and email <> lower(email);

create or replace function public.normalize_workspace_membership_email()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.email is not null then
    new.email := lower(btrim(new.email));
  end if;
  return new;
end;
$$;

drop trigger if exists normalize_workspace_membership_email on public.workspace_memberships;
create trigger normalize_workspace_membership_email
  before insert or update of email on public.workspace_memberships
  for each row execute function public.normalize_workspace_membership_email();

update public.workspace_memberships
set is_default = false
where status <> 'active' and is_default;

create or replace function public.enforce_workspace_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'owner' and old.status = 'active' and (
    tg_op = 'DELETE'
    or new.role <> 'owner'
    or new.status <> 'active'
    or new.workspace_id <> old.workspace_id
  ) then
    if tg_op = 'DELETE'
      and old.user_id is not null
      and not exists (select 1 from auth.users where id = old.user_id)
    then
      return old;
    end if;

    -- transfer_workspace_ownership() names the workspace here while it flips
    -- the old owner and promotes the new one in the same transaction.
    if coalesce(current_setting('policydesk.ownership_transfer', true), '') = old.workspace_id::text then
      return case when tg_op = 'DELETE' then old else new end;
    end if;

    perform 1 from public.workspaces where id = old.workspace_id for update;
    if not found then
      return old;
    end if;

    raise exception 'The workspace owner cannot be removed or demoted. Transfer ownership first.'
      using errcode = 'check_violation';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists enforce_workspace_owner on public.workspace_memberships;
create trigger enforce_workspace_owner
  before update of role, status, workspace_id or delete on public.workspace_memberships
  for each row execute function public.enforce_workspace_owner();

-- Exactly one active owner per workspace; ownership moves only through
-- public.transfer_workspace_ownership().
create unique index if not exists workspace_memberships_one_owner_per_workspace_idx
  on public.workspace_memberships (workspace_id) where role = 'owner' and status = 'active';

-- Invitation codes are generated and validated by the FastAPI workspace service.
-- Codes are hashed for lookup and encrypted for admin-only recovery through the API.
create table if not exists public.workspace_join_codes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  code_ciphertext text,
  created_by uuid references auth.users(id) on delete set null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  constraint workspace_join_codes_expiration_valid check (expires_at > created_at)
);
alter table public.workspace_join_codes add column if not exists code_ciphertext text;
create index if not exists workspace_join_codes_workspace_created_idx
  on public.workspace_join_codes (workspace_id, created_at desc);
alter table public.workspace_join_codes enable row level security;
revoke all on table public.workspace_join_codes from anon, authenticated;

alter table public.workspaces enable row level security;
alter table public.workspace_memberships enable row level security;
drop policy if exists "Users can read their own workspace memberships" on public.workspace_memberships;
create policy "Users can read their own workspace memberships" on public.workspace_memberships
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "Workspace members can read their workspace" on public.workspaces;
create policy "Workspace members can read their workspace" on public.workspaces
  for select to authenticated using (
    exists (
      select 1 from public.workspace_memberships membership
      where membership.workspace_id = public.workspaces.id
        and membership.user_id = (select auth.uid())
        and membership.status = 'active'
    )
  );

create table if not exists public.policies (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users(id) on delete cascade,
  created_by text not null default 'Unknown member',
  name text not null,
  description text not null default '',
  labels text[] not null default '{}',
  status text not null default 'active' check (status in ('draft', 'active', 'inactive')),
  effective_from date,
  effective_until date,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint policy_effective_dates_valid check (effective_until is null or effective_from is null or effective_until >= effective_from)
);

-- Upgrade existing installations without removing policy data.
alter table public.policies add column if not exists owner_id uuid references auth.users(id) on delete cascade;
alter table public.policies add column if not exists created_by text not null default 'Unknown member';
alter table public.policies add column if not exists labels text[] not null default '{}';
-- Existing databases may still have a legacy skills column. The app no longer reads or writes it.
alter table public.policies add column if not exists status text not null default 'active';
alter table public.policies add column if not exists effective_from date;
alter table public.policies add column if not exists effective_until date;
alter table public.policies add column if not exists severity text not null default 'medium'
  constraint policies_severity_check check (severity in ('low', 'medium', 'high'));
alter table public.policies add column if not exists workspace_id uuid references public.workspaces(id) on delete cascade;

create index if not exists policies_owner_updated_idx on public.policies (owner_id, updated_at desc);
alter table public.policies enable row level security;

drop policy if exists "Users can read their policies" on public.policies;
create policy "Users can read their policies" on public.policies for select to authenticated using (owner_id = (select auth.uid()));

drop policy if exists "Users can create their policies" on public.policies;
create policy "Users can create their policies" on public.policies for insert to authenticated with check (owner_id = (select auth.uid()));

drop policy if exists "Users can update their policies" on public.policies;
create policy "Users can update their policies" on public.policies for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

drop policy if exists "Users can delete their policies" on public.policies;
create policy "Users can delete their policies" on public.policies for delete to authenticated using (owner_id = (select auth.uid()));

create table if not exists public.policy_labels (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_by text not null default 'Unknown member',
  name text not null check (char_length(name) between 2 and 32),
  workspace_id uuid references public.workspaces(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint policy_labels_owner_name_unique unique (owner_id, name)
);


create index if not exists policy_labels_owner_name_idx on public.policy_labels (owner_id, name);
create unique index if not exists policy_labels_owner_lower_name_unique on public.policy_labels (owner_id, lower(name));
alter table public.policy_labels enable row level security;

drop policy if exists "Users can read their policy labels" on public.policy_labels;
create policy "Users can read their policy labels" on public.policy_labels for select to authenticated using (owner_id = (select auth.uid()));

drop policy if exists "Users can create their policy labels" on public.policy_labels;
create policy "Users can create their policy labels" on public.policy_labels for insert to authenticated with check (owner_id = (select auth.uid()));

drop policy if exists "Users can update their policy labels" on public.policy_labels;
create policy "Users can update their policy labels" on public.policy_labels for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

drop policy if exists "Users can delete their policy labels" on public.policy_labels;
create policy "Users can delete their policy labels" on public.policy_labels for delete to authenticated using (owner_id = (select auth.uid()));

-- Policy activity history powers the dashboard's additions, removals, drafts, and scheduled events chart.
create table if not exists public.policy_activity (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  policy_id uuid not null,
  policy_name text not null,
  activity_type text not null check (activity_type in ('added', 'removed', 'draft', 'scheduled')),
  workspace_id uuid references public.workspaces(id) on delete cascade,
  occurred_at timestamptz not null default now()
);
alter table public.policy_activity add column if not exists workspace_id uuid references public.workspaces(id) on delete cascade;
create index if not exists policy_activity_owner_occurred_idx on public.policy_activity (owner_id, occurred_at desc);
alter table public.policy_activity enable row level security;
drop policy if exists "Users can read their policy activity" on public.policy_activity;
create policy "Users can read their policy activity" on public.policy_activity for select to authenticated using (owner_id = (select auth.uid()));
drop policy if exists "Users can create their policy activity" on public.policy_activity;
create policy "Users can create their policy activity" on public.policy_activity for insert to authenticated with check (owner_id = (select auth.uid()));
alter table public.policies add column if not exists workspace_id uuid references public.workspaces(id) on delete cascade;
alter table public.policy_labels add column if not exists workspace_id uuid references public.workspaces(id) on delete cascade;
alter table public.policy_activity add column if not exists workspace_id uuid references public.workspaces(id) on delete cascade;

alter table public.policies alter column owner_id drop not null;
alter table public.policies drop constraint if exists policies_owner_id_fkey;
alter table public.policies add constraint policies_owner_id_fkey foreign key (owner_id) references auth.users(id) on delete set null;
alter table public.policy_labels alter column owner_id drop not null;
alter table public.policy_labels drop constraint if exists policy_labels_owner_id_fkey;
alter table public.policy_labels add constraint policy_labels_owner_id_fkey foreign key (owner_id) references auth.users(id) on delete set null;

-- Give existing content owners a personal workspace if they do not have one.
with content_owners as (
  select owner_id as user_id from public.policies where owner_id is not null
  union select owner_id from public.policy_labels where owner_id is not null
  union select owner_id from public.policy_activity where owner_id is not null
), owners_without_membership as (
  select owner.user_id from content_owners owner
  where not exists (select 1 from public.workspace_memberships membership where membership.user_id = owner.user_id)
), existing_workspaces as (
  select distinct on (workspace.created_by) workspace.created_by as user_id, workspace.id as workspace_id
  from public.workspaces workspace join content_owners owner on owner.user_id = workspace.created_by
  order by workspace.created_by, workspace.created_at, workspace.id
), new_workspaces as (
  insert into public.workspaces (name, created_by)
  select coalesce(nullif(users.raw_user_meta_data ->> 'full_name', ''), nullif(users.raw_user_meta_data ->> 'name', ''), split_part(users.email, '@', 1), 'My workspace') || '’s workspace', owner.user_id
  from owners_without_membership owner
  join auth.users users on users.id = owner.user_id
  where not exists (select 1 from existing_workspaces workspace where workspace.user_id = owner.user_id)
  returning id, created_by
), primary_workspaces as (
  select user_id, workspace_id from existing_workspaces
  union all
  select created_by, id from new_workspaces
)
insert into public.workspace_memberships (workspace_id, user_id, email, display_name, role, status, is_default)
select workspace.workspace_id, workspace.user_id, users.email,
  coalesce(nullif(users.raw_user_meta_data ->> 'full_name', ''), nullif(users.raw_user_meta_data ->> 'name', ''), split_part(users.email, '@', 1)),
  'security_admin', 'active', not exists (
    select 1 from public.workspace_memberships active_default
    where active_default.user_id = workspace.user_id and active_default.status = 'active' and active_default.is_default
  )
from primary_workspaces workspace
join content_owners owner on owner.user_id = workspace.user_id
join auth.users users on users.id = workspace.user_id
where not exists (select 1 from public.workspace_memberships membership where membership.user_id = workspace.user_id)
on conflict (workspace_id, user_id) do nothing;

with content_owners as (
  select owner_id as user_id from public.policies where owner_id is not null
  union select owner_id from public.policy_labels where owner_id is not null
  union select owner_id from public.policy_activity where owner_id is not null
), users_without_default as (
  select distinct owner.user_id from content_owners owner
  where exists (select 1 from public.workspace_memberships membership where membership.user_id = owner.user_id and membership.status = 'active')
    and not exists (select 1 from public.workspace_memberships membership where membership.user_id = owner.user_id and membership.status = 'active' and membership.is_default)
)
update public.workspace_memberships target
set is_default = true, updated_at = now()
from users_without_default owner
where target.id = (
  select candidate.id from public.workspace_memberships candidate
  where candidate.user_id = owner.user_id and candidate.status = 'active'
  order by candidate.created_at, candidate.id limit 1
);

update public.policies policy
set workspace_id = (select candidate.workspace_id from public.workspace_memberships candidate
  where candidate.user_id = policy.owner_id
  order by (candidate.status = 'active' and candidate.is_default) desc, (candidate.status = 'active') desc, candidate.created_at
  limit 1)
where policy.workspace_id is null and policy.owner_id is not null;

update public.policy_labels label
set workspace_id = (select candidate.workspace_id from public.workspace_memberships candidate
  where candidate.user_id = label.owner_id
  order by (candidate.status = 'active' and candidate.is_default) desc, (candidate.status = 'active') desc, candidate.created_at
  limit 1)
where label.workspace_id is null and label.owner_id is not null;

update public.policy_activity activity
set workspace_id = (select candidate.workspace_id from public.workspace_memberships candidate
  where candidate.user_id = activity.owner_id
  order by (candidate.status = 'active' and candidate.is_default) desc, (candidate.status = 'active') desc, candidate.created_at
  limit 1)
where activity.workspace_id is null and activity.owner_id is not null;

-- Labels are unique within the shared workspace library, not per author.
delete from public.policy_labels duplicate
using public.policy_labels kept
where duplicate.workspace_id = kept.workspace_id
  and lower(duplicate.name) = lower(kept.name)
  and (duplicate.created_at, duplicate.id) > (kept.created_at, kept.id);

alter table public.policy_labels alter column workspace_id set not null;
alter table public.policy_activity alter column workspace_id set not null;
alter table public.policies alter column workspace_id set not null;
alter table public.policy_labels drop constraint if exists policy_labels_owner_name_unique;
drop index if exists public.policy_labels_owner_lower_name_unique;
create unique index if not exists policy_labels_workspace_lower_name_unique on public.policy_labels (workspace_id, lower(name));
create index if not exists policy_labels_workspace_name_idx on public.policy_labels (workspace_id, name);
create index if not exists policies_workspace_updated_idx on public.policies (workspace_id, updated_at desc);
create index if not exists policy_activity_workspace_occurred_idx on public.policy_activity (workspace_id, occurred_at desc);

-- Workspace membership is the tenant boundary for AI policy content and its history.
drop policy if exists "Users can read their policies" on public.policies;
create policy "Workspace members can read policies" on public.policies for select to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policies.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);
drop policy if exists "Users can create their policies" on public.policies;
create policy "Workspace members can create policies" on public.policies for insert to authenticated with check (
  owner_id = (select auth.uid()) and exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policies.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);
drop policy if exists "Users can update their policies" on public.policies;
create policy "Workspace members can update policies" on public.policies for update to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policies.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
) with check (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policies.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);
drop policy if exists "Users can delete their policies" on public.policies;
create policy "Workspace members can delete policies" on public.policies for delete to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policies.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);

drop policy if exists "Users can read their policy labels" on public.policy_labels;
create policy "Workspace members can read policy labels" on public.policy_labels for select to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policy_labels.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);
drop policy if exists "Users can create their policy labels" on public.policy_labels;
create policy "Workspace members can create policy labels" on public.policy_labels for insert to authenticated with check (
  owner_id = (select auth.uid()) and exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policy_labels.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);
drop policy if exists "Users can update their policy labels" on public.policy_labels;
create policy "Workspace members can update policy labels" on public.policy_labels for update to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policy_labels.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
) with check (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policy_labels.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);
drop policy if exists "Users can delete their policy labels" on public.policy_labels;
create policy "Workspace members can delete policy labels" on public.policy_labels for delete to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policy_labels.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);

drop policy if exists "Users can read their policy activity" on public.policy_activity;
create policy "Workspace members can read policy activity" on public.policy_activity for select to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policy_activity.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);
drop policy if exists "Users can create their policy activity" on public.policy_activity;
create policy "Workspace members can create policy activity" on public.policy_activity for insert to authenticated with check (
  owner_id = (select auth.uid()) and exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policy_activity.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);

alter table public.policies drop constraint if exists policies_status_check;
alter table public.policies add constraint policies_status_check
  check (status in ('draft', 'pending', 'active', 'inactive', 'rejected'));
alter table public.policies alter column status set default 'draft';

-- The version increases when a material field changes, so each decision is tied
-- to the exact content that was reviewed.
alter table public.policies add column if not exists version integer not null default 1;
alter table public.policies add column if not exists submitted_by uuid references auth.users(id) on delete set null;
alter table public.policies add column if not exists submitted_at timestamptz;

-- Approval history is append-only and written by the API with the service role
-- after it verifies workspace membership and the admin role.
create table if not exists public.policy_approval_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  policy_id uuid not null,
  policy_name text not null,
  policy_version integer not null,
  action text not null check (action in ('submitted', 'approved', 'rejected', 'reopened', 'deactivated', 'reactivated')),
  actor_id uuid references auth.users(id) on delete set null,
  actor_name text not null default 'Unknown member',
  note text not null default '' check (char_length(note) <= 1000),
  self_approved boolean not null default false,
  occurred_at timestamptz not null default now()
);
create index if not exists policy_approval_events_policy_occurred_idx
  on public.policy_approval_events (workspace_id, policy_id, occurred_at desc);

alter table public.policy_approval_events enable row level security;
revoke insert, update, delete on table public.policy_approval_events from anon, authenticated;
drop policy if exists "Workspace members can read policy approval events" on public.policy_approval_events;
create policy "Workspace members can read policy approval events" on public.policy_approval_events for select to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = policy_approval_events.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);

-- GitHub repository integration. The FastAPI repository services own every write:
-- they verify membership and the admin role, then use the service role. Members
-- read connections, repositories, and review requests through RLS. GitHub App
-- secrets and installation tokens are never stored in these tables.
create table if not exists public.repository_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider text not null check (provider in ('github')),
  installation_id bigint not null,
  account_login text not null,
  account_type text not null check (account_type in ('User', 'Organization')),
  status text not null default 'active' check (status in ('active', 'suspended')),
  connected_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint repository_connections_installation_unique unique (provider, installation_id)
);
create index if not exists repository_connections_workspace_idx on public.repository_connections (workspace_id);
-- Outcome of the latest repository listing: still importing, done, or why it failed.
alter table public.repository_connections add column if not exists sync_error text;
alter table public.repository_connections add column if not exists last_synced_at timestamptz;

create table if not exists public.repositories (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null references public.repository_connections(id) on delete cascade,
  provider text not null check (provider in ('github')),
  provider_repository_id bigint not null,
  owner text not null,
  name text not null,
  full_name text not null,
  html_url text not null,
  default_branch text not null default '',
  is_private boolean not null default false,
  description text,
  language text,
  stargazers_count integer not null default 0 check (stargazers_count >= 0),
  forks_count integer not null default 0 check (forks_count >= 0),
  visibility text not null default 'public' constraint repositories_visibility_check check (visibility in ('public', 'private', 'internal')),
  provider_updated_at timestamptz,
  is_linked boolean not null default true,
  sync_status text not null default 'idle' check (sync_status in ('idle', 'syncing', 'succeeded', 'failed')),
  sync_error text,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint repositories_provider_repository_unique unique (provider, provider_repository_id)
);
create index if not exists repositories_workspace_connection_idx on public.repositories (workspace_id, connection_id);

create table if not exists public.merge_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  repository_id uuid not null references public.repositories(id) on delete cascade,
  provider text not null check (provider in ('github')),
  provider_request_id bigint not null,
  number integer not null,
  title text not null,
  description text not null default '',
  html_url text not null,
  state text not null check (state in ('open', 'closed', 'merged')),
  is_draft boolean not null default false,
  author_login text not null default '',
  author_avatar_url text,
  source_branch text not null default '',
  target_branch text not null default '',
  head_sha text not null default '',
  base_sha text not null default '',
  files_added integer not null default 0,
  files_modified integer not null default 0,
  files_removed integer not null default 0,
  files_renamed integer not null default 0,
  additions integer not null default 0,
  deletions integer not null default 0,
  provider_created_at timestamptz not null,
  provider_updated_at timestamptz not null,
  closed_at timestamptz,
  merged_at timestamptz,
  last_synced_at timestamptz not null default now(),
  constraint merge_requests_provider_request_unique unique (provider, repository_id, provider_request_id)
);
create index if not exists merge_requests_workspace_state_updated_idx
  on public.merge_requests (workspace_id, state, provider_updated_at desc);

create table if not exists public.merge_request_files (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  merge_request_id uuid not null references public.merge_requests(id) on delete cascade,
  filename text not null,
  previous_filename text,
  status text not null check (status in ('added', 'modified', 'removed', 'renamed')),
  additions integer not null default 0,
  deletions integer not null default 0,
  changes integer not null default 0,
  patch text,
  blob_sha text,
  constraint merge_request_files_filename_unique unique (merge_request_id, filename)
);

-- Delivery IDs give replay protection for signed GitHub webhooks.
create table if not exists public.provider_webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('github')),
  delivery_id text not null,
  event text not null,
  action text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  outcome text not null default 'pending' check (outcome in ('pending', 'processed', 'ignored', 'failed')),
  error text,
  constraint provider_webhook_deliveries_delivery_unique unique (provider, delivery_id)
);

alter table public.repository_connections enable row level security;
alter table public.repositories enable row level security;
alter table public.merge_requests enable row level security;
alter table public.merge_request_files enable row level security;
-- No policies: only the service role reads or writes webhook deliveries.
alter table public.provider_webhook_deliveries enable row level security;

revoke insert, update, delete on table public.repository_connections from anon, authenticated;
revoke insert, update, delete on table public.repositories from anon, authenticated;
revoke insert, update, delete on table public.merge_requests from anon, authenticated;
revoke insert, update, delete on table public.merge_request_files from anon, authenticated;
revoke all on table public.provider_webhook_deliveries from anon, authenticated;

drop policy if exists "Workspace members can read repository connections" on public.repository_connections;
create policy "Workspace members can read repository connections" on public.repository_connections for select to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = repository_connections.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);
drop policy if exists "Workspace members can read repositories" on public.repositories;
create policy "Workspace members can read repositories" on public.repositories for select to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = repositories.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);
drop policy if exists "Workspace members can read merge requests" on public.merge_requests;
create policy "Workspace members can read merge requests" on public.merge_requests for select to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = merge_requests.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);
drop policy if exists "Workspace members can read merge request files" on public.merge_request_files;
create policy "Workspace members can read merge request files" on public.merge_request_files for select to authenticated using (
  exists (select 1 from public.workspace_memberships membership where membership.workspace_id = merge_request_files.workspace_id and membership.user_id = (select auth.uid()) and membership.status = 'active')
);

-- Policy review (submit, approve, reject) is optional per workspace and off by
-- default, for new and existing workspaces.
alter table public.workspaces add column if not exists policy_review_enabled boolean not null default false;

alter table public.policy_approval_events drop constraint if exists policy_approval_events_action_check;
alter table public.policy_approval_events add constraint policy_approval_events_action_check
  check (action in ('submitted', 'approved', 'rejected', 'reopened', 'deactivated', 'reactivated', 'published', 'returned_to_draft'));

-- Content that was never approved must not go live on its own, so anything
-- waiting for review (or rejected) in a review-off workspace returns to draft.
with returned as (
  update public.policies policy
  set status = 'draft', submitted_by = null, submitted_at = null, updated_at = now()
  from public.workspaces workspace
  where workspace.id = policy.workspace_id
    and not workspace.policy_review_enabled
    and policy.status in ('pending', 'rejected')
  returning policy.workspace_id, policy.id, policy.name, policy.version
)
insert into public.policy_approval_events (workspace_id, policy_id, policy_name, policy_version, action, actor_name, note)
select workspace_id, id, name, version, 'returned_to_draft', 'Policy Desk', 'Policy review is now optional and is off for this workspace.'
from returned;

-- The API is the only writer of policies and workspaces. It checks membership,
-- applies the workspace's review setting, and then writes with the service role.
-- Without this, any member could set a policy's status through the REST gateway.
revoke insert, update on table public.policies from anon, authenticated;
drop policy if exists "Workspace members can create policies" on public.policies;
drop policy if exists "Workspace members can update policies" on public.policies;
revoke insert, update, delete on table public.workspaces from anon, authenticated;
-- Memberships likewise: the API's service role is the only writer. Revoking the
-- grants (not just relying on RLS default-deny) also keeps TRUNCATE, which row
-- level security never covers, out of client roles' reach.
revoke insert, update, delete, truncate on table public.workspace_memberships from anon, authenticated;

-- A review-off workspace can never hold a policy that is waiting for review, even
-- if the setting changes while a submission is being saved.
create or replace function public.enforce_policy_review_state()
returns trigger language plpgsql set search_path = '' as $$
declare
  review_enabled boolean;
begin
  if new.status in ('pending', 'rejected') then
    -- The share lock waits for a setting change that is still in progress.
    select workspace.policy_review_enabled into review_enabled
    from public.workspaces workspace where workspace.id = new.workspace_id for share;
    if not coalesce(review_enabled, false) then
      raise exception 'Policy review is turned off for this workspace.' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists enforce_policy_review_state on public.policies;
create trigger enforce_policy_review_state before insert or update of status, workspace_id on public.policies
  for each row execute function public.enforce_policy_review_state();

-- Changes the setting and, when turning review off, returns unapproved policies
-- to draft in the same transaction. Returns how many policies were returned.
create or replace function public.set_workspace_policy_review(p_workspace_id uuid, p_enabled boolean, p_actor_id uuid, p_actor_name text)
returns integer language plpgsql set search_path = '' as $$
declare
  was_enabled boolean;
  returned_count integer := 0;
begin
  if not exists (
    select 1 from public.workspace_memberships membership
    where membership.workspace_id = p_workspace_id and membership.user_id = p_actor_id
      and membership.role = 'owner' and membership.status = 'active'
  ) then
    raise exception 'Only the workspace owner can change policy review.' using errcode = 'insufficient_privilege';
  end if;

  select workspace.policy_review_enabled into was_enabled
  from public.workspaces workspace where workspace.id = p_workspace_id for update;
  if was_enabled is not distinct from p_enabled then
    return 0;
  end if;
  update public.workspaces set policy_review_enabled = p_enabled, updated_at = now() where id = p_workspace_id;

  if not p_enabled then
    with returned as (
      update public.policies
      set status = 'draft', submitted_by = null, submitted_at = null, updated_at = now()
      where workspace_id = p_workspace_id and status in ('pending', 'rejected')
      returning workspace_id, id, name, version
    )
    insert into public.policy_approval_events (workspace_id, policy_id, policy_name, policy_version, action, actor_id, actor_name, note)
    select workspace_id, id, name, version, 'returned_to_draft', p_actor_id, p_actor_name, 'Policy review was turned off.'
    from returned;
    get diagnostics returned_count = row_count;
  end if;
  return returned_count;
end;
$$;
revoke all on function public.set_workspace_policy_review(uuid, boolean, uuid, text) from public, anon, authenticated;
grant execute on function public.set_workspace_policy_review(uuid, boolean, uuid, text) to service_role;

-- Ownership transfer: one transaction, two rows. The actor must be the active
-- owner; the target must be an active security admin of the same workspace.
-- The old owner becomes a security admin, and a failure rolls back both rows,
-- so the workspace always keeps exactly one active owner.
create or replace function public.transfer_workspace_ownership(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_target_member_id uuid
)
returns public.workspace_memberships
language plpgsql
set search_path = ''
as $$
declare
  v_actor public.workspace_memberships%rowtype;
  v_target public.workspace_memberships%rowtype;
  v_result public.workspace_memberships%rowtype;
begin
  -- Lock the workspace row first, matching enforce_workspace_owner() and other membership functions.
  perform 1 from public.workspaces where id = p_workspace_id for update;

  select * into v_actor
  from public.workspace_memberships
  where workspace_id = p_workspace_id and user_id = p_actor_id
  for update;

  if not found or v_actor.role <> 'owner' or v_actor.status <> 'active' then
    raise exception 'Only the workspace owner can transfer ownership.'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_target
  from public.workspace_memberships
  where id = p_target_member_id and workspace_id = p_workspace_id
  for update;

  if not found or v_target.role <> 'security_admin' or v_target.status <> 'active' then
    raise exception 'Ownership can only be transferred to an active security admin.'
      using errcode = 'insufficient_privilege';
  end if;
  if v_target.id = v_actor.id then
    raise exception 'You already own this workspace.' using errcode = 'insufficient_privilege';
  end if;

  perform set_config('policydesk.ownership_transfer', p_workspace_id::text, true);

  update public.workspace_memberships
  set role = 'security_admin', updated_at = now()
  where id = v_actor.id;

  update public.workspace_memberships
  set role = 'owner', updated_at = now()
  where id = v_target.id;

  select * into v_result from public.workspace_memberships where id = v_target.id;
  return v_result;
end;
$$;
revoke all on function public.transfer_workspace_ownership(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.transfer_workspace_ownership(uuid, uuid, uuid) to service_role;

-- Pull request actions. Merging, closing and reopening are done with the acting person's own GitHub
-- authorization, kept here per Policy Desk user. Tokens are encrypted by the API before they are stored,
-- and only the service role can read or write the table.
create table if not exists public.github_user_links (
  user_id uuid primary key references auth.users(id) on delete cascade,
  github_user_id bigint not null,
  github_login text not null,
  access_token text not null,
  access_expires_at timestamptz,
  refresh_token text,
  refresh_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- No policies: only the service role reads or writes GitHub tokens.
alter table public.github_user_links enable row level security;

-- Only the API writes policy labels and policy activity, after checking workspace membership
-- and applying label rules. Workspace members can still read both tables directly.
revoke insert, update, delete on table public.policy_labels from anon, authenticated;
drop policy if exists "Workspace members can create policy labels" on public.policy_labels;
drop policy if exists "Workspace members can update policy labels" on public.policy_labels;
drop policy if exists "Workspace members can delete policy labels" on public.policy_labels;

revoke insert, update, delete on table public.policy_activity from anon, authenticated;
drop policy if exists "Workspace members can create policy activity" on public.policy_activity;

-- Renames a workspace label and updates matching policies in a single transaction,
-- deduplicating any policy label list that already contains the new name.
create or replace function public.rename_policy_label(
  p_workspace_id uuid,
  p_label_id uuid,
  p_new_name text
)
returns setof public.policy_labels
language plpgsql
set search_path = ''
as $$
declare
  v_label public.policy_labels%rowtype;
  v_old_name text;
begin
  select *
  into v_label
  from public.policy_labels
  where id = p_label_id
    and workspace_id = p_workspace_id
  for update;

  if not found then
    return;
  end if;

  v_old_name := v_label.name;
  if v_old_name = p_new_name then
    return next v_label;
    return;
  end if;

  update public.policy_labels
  set name = p_new_name
  where id = p_label_id
    and workspace_id = p_workspace_id
  returning * into v_label;

  update public.policies
  set labels = coalesce(
    (
      select array_agg(mapped.label order by mapped.first_pos)
      from (
        select
          case when elem.label = v_old_name then p_new_name else elem.label end as label,
          min(elem.pos) as first_pos
        from unnest(public.policies.labels) with ordinality as elem(label, pos)
        group by 1
      ) as mapped
    ),
    '{}'::text[]
  ),
  updated_at = now()
  where workspace_id = p_workspace_id
    and labels @> array[v_old_name];

  return next v_label;
end;
$$;
revoke all on function public.rename_policy_label(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.rename_policy_label(uuid, uuid, text) to service_role;
revoke all on table public.github_user_links from anon, authenticated;

-- The one-word CI result shown in the review queue. Details are read live from GitHub.
alter table public.merge_requests add column if not exists checks_state text
  check (checks_state in ('success', 'failure', 'pending'));

-- The API is the only deleter of policies. It checks admin membership and then
-- deletes with the service role, so non-admins cannot delete policies via REST.
revoke delete on table public.policies from anon, authenticated;
drop policy if exists "Workspace members can delete policies" on public.policies;

-- Replaces the changed-file list for a merge request in a single transaction,
-- locking the parent merge_requests row so concurrent webhook deliveries for
-- the same pull request serialize cleanly without unique-key collisions.
create or replace function public.replace_merge_request_files(
  p_merge_request_id uuid,
  p_workspace_id uuid,
  p_files jsonb
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform 1
  from public.merge_requests
  where id = p_merge_request_id
    and workspace_id = p_workspace_id
  for update;

  if not found then
    return;
  end if;

  with incoming as (
    select distinct on (item->>'filename')
      item->>'filename' as filename,
      item->>'previous_filename' as previous_filename,
      item->>'status' as status,
      coalesce((item->>'additions')::integer, 0) as additions,
      coalesce((item->>'deletions')::integer, 0) as deletions,
      coalesce((item->>'changes')::integer, 0) as changes,
      item->>'patch' as patch,
      item->>'blob_sha' as blob_sha
    from jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) as item
    where item->>'filename' is not null
    order by item->>'filename'
  )
  delete from public.merge_request_files existing
  where existing.merge_request_id = p_merge_request_id
    and existing.workspace_id = p_workspace_id
    and not exists (
      select 1
      from incoming
      where incoming.filename = existing.filename
    );

  with incoming as (
    select distinct on (item->>'filename')
      item->>'filename' as filename,
      item->>'previous_filename' as previous_filename,
      item->>'status' as status,
      coalesce((item->>'additions')::integer, 0) as additions,
      coalesce((item->>'deletions')::integer, 0) as deletions,
      coalesce((item->>'changes')::integer, 0) as changes,
      item->>'patch' as patch,
      item->>'blob_sha' as blob_sha
    from jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) as item
    where item->>'filename' is not null
    order by item->>'filename'
  )
  insert into public.merge_request_files (
    workspace_id,
    merge_request_id,
    filename,
    previous_filename,
    status,
    additions,
    deletions,
    changes,
    patch,
    blob_sha
  )
  select
    p_workspace_id,
    p_merge_request_id,
    incoming.filename,
    incoming.previous_filename,
    incoming.status,
    incoming.additions,
    incoming.deletions,
    incoming.changes,
    incoming.patch,
    incoming.blob_sha
  from incoming
  on conflict (merge_request_id, filename) do update
  set
    previous_filename = excluded.previous_filename,
    status = excluded.status,
    additions = excluded.additions,
    deletions = excluded.deletions,
    changes = excluded.changes,
    patch = excluded.patch,
    blob_sha = excluded.blob_sha;
end;
$$;

revoke all on function public.replace_merge_request_files(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_merge_request_files(uuid, uuid, jsonb) to service_role;

-- In-app GitHub App connection (App-manifest flow).
-- 1) The one GitHub App this server uses. Secrets are Fernet-encrypted by the API; no one but the service role can read this table.
-- 2) One-time setup states, so a manifest callback link can be used once.
create table if not exists public.github_app_credentials (
  singleton boolean primary key default true check (singleton),
  app_id bigint not null,
  slug text not null,
  name text not null,
  html_url text,
  client_id text not null,
  target_type text not null check (target_type in ('personal', 'organization')),
  target_login text,
  workspace_id uuid references public.workspaces(id) on delete set null,
  connected_by uuid references auth.users(id) on delete set null,
  encrypted_client_secret text not null,
  encrypted_private_key text not null,
  encrypted_webhook_secret text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.github_app_setup_states (
  nonce text primary key,
  user_id uuid not null,
  workspace_id uuid,
  origin text not null default 'workspace',
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint github_app_setup_states_origin_workspace_check check (
    (origin = 'workspace' and workspace_id is not null)
    or (origin = 'setup' and workspace_id is null)
  )
);
create index if not exists github_app_setup_states_expires_idx on public.github_app_setup_states (expires_at);

-- No policies: only the service role reads or writes these tables.
alter table public.github_app_credentials enable row level security;
alter table public.github_app_setup_states enable row level security;
revoke all on table public.github_app_credentials from anon, authenticated;
revoke all on table public.github_app_setup_states from anon, authenticated;

-- B1 installs the boundary without changing existing writers, including signup and seeds.
-- B2 must drain those writers, add the live purpose checks and switch to admin creation
-- before setting enforced = true. Never expose the switch through the API.
create schema zentra_admission;
revoke all on schema zentra_admission from public, anon, authenticated, service_role;

create table zentra_admission.settings (
  singleton boolean primary key default true check (singleton),
  enforced boolean not null
);
insert into zentra_admission.settings (enforced) values (false);

create table zentra_admission.reservations (
  idempotency_key uuid primary key,
  user_id uuid unique,
  email text,
  purpose text check (purpose in ('open', 'setup', 'invite', 'join')),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  check ((user_id is null) = (purpose is null)),
  check (consumed_at is null or user_id is not null),
  check ((email is not null) = (user_id is not null and consumed_at is null))
);
create index reservations_expiry on zentra_admission.reservations (expires_at)
  where email is not null;
create index reservations_consumption on zentra_admission.reservations (consumed_at)
  where consumed_at is not null;

alter table zentra_admission.settings enable row level security;
alter table zentra_admission.reservations enable row level security;
revoke all on all tables in schema zentra_admission from public, anon, authenticated, service_role;

-- Runs independently of enforcement. Keep only the expired unused key and timestamp
-- so a delayed retry cannot start a fresh window. Consumed rows already have no email.
create function public.purge_auth_admissions() returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update zentra_admission.reservations
  set email = null, user_id = null, purpose = null
  where email is not null and expires_at <= statement_timestamp();

  delete from zentra_admission.reservations
  where consumed_at <= statement_timestamp() - interval '24 hours';
end;
$$;
revoke all on function public.purge_auth_admissions() from public, anon, authenticated;
grant execute on function public.purge_auth_admissions() to service_role;

-- Only an identical pending retry succeeds, without extending the two-minute deadline.
-- Used keys are retained for 24 hours after consumption. Expired unused keys stay retired.
create function public.reserve_auth_admission(
  p_user_id uuid, p_email text, p_key uuid, p_purpose text
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  canonical_email text := lower(btrim(p_email));
begin
  if (select enforced from zentra_admission.settings) is not true
     or p_user_id is null or p_key is null
     or nullif(canonical_email, '') is null
     or p_purpose is null or p_purpose not in ('open', 'setup', 'invite', 'join') then
    raise exception 'Admission unavailable' using errcode = '22023';
  end if;

  insert into zentra_admission.reservations (user_id, email, idempotency_key, purpose, expires_at)
  values (p_user_id, canonical_email, p_key, p_purpose, clock_timestamp() + interval '2 minutes')
  on conflict do nothing;

  if not found and not exists (
    select 1 from zentra_admission.reservations
    where user_id = p_user_id and email = canonical_email and idempotency_key = p_key
      and purpose = p_purpose and consumed_at is null and expires_at > clock_timestamp()
    for update
  ) then
    raise exception 'Admission conflict' using errcode = '23505';
  end if;
end;
$$;
revoke all on function public.reserve_auth_admission(uuid, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.reserve_auth_admission(uuid, text, uuid, text) to service_role;

create function zentra_admission.check_auth_admission() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- Only an explicit false preserves legacy behavior. A missing setting fails closed.
  if (select enforced from zentra_admission.settings) is false then
    return new;
  end if;

  -- No client metadata or confirmation flags. Auth fills those later in this transaction.
  update zentra_admission.reservations
  set consumed_at = clock_timestamp(), email = null
  where user_id = new.id and email = lower(btrim(new.email))
    and new.is_anonymous is not true and consumed_at is null and expires_at > clock_timestamp();
  if not found then
    raise exception 'Admission required' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function zentra_admission.check_auth_admission()
  from public, anon, authenticated, service_role;

create trigger check_auth_admission after insert on auth.users
  for each row execute function zentra_admission.check_auth_admission();

-- First-run setup and the global Platform owner role.
-- One row: who owns the platform (separate from workspace roles; it grants no workspace access) and
-- the SHA-256 hash of the current one-time setup code. An existing install gets the row with NO
-- owner: the migration never guesses one, and no other table is changed. Only the service role
-- (the API) can read or write it.
create table if not exists public.platform_setup (
  singleton boolean primary key default true check (singleton),
  owner_id uuid references auth.users(id) on delete set null,
  claimed_at timestamptz,
  setup_code_hash text check (setup_code_hash ~ '^[0-9a-f]{64}$'),
  setup_code_expires_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint platform_setup_code_complete check ((setup_code_hash is null) = (setup_code_expires_at is null)),
  constraint platform_setup_no_code_once_owned check (owner_id is null or setup_code_hash is null)
);

insert into public.platform_setup (singleton) values (true) on conflict (singleton) do nothing;

alter table public.platform_setup enable row level security;
revoke all on table public.platform_setup from anon, authenticated;

-- Atomic and one-time: the row lock makes concurrent claims queue, and every claim after the
-- first sees an owner. The API checks the code in constant time first; this re-checks it so a
-- code replaced in between cannot win.
create or replace function public.claim_platform_owner(p_user_id uuid, p_code_hash text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  current_row public.platform_setup%rowtype;
begin
  select * into current_row from public.platform_setup where singleton for update;
  if not found then
    return 'invalid';
  end if;
  if current_row.owner_id is not null then
    return 'completed';
  end if;
  if current_row.setup_code_hash is null
    or current_row.setup_code_expires_at <= now()
    or current_row.setup_code_hash <> p_code_hash then
    return 'invalid';
  end if;
  update public.platform_setup
     set owner_id = p_user_id,
         claimed_at = now(),
         setup_code_hash = null,
         setup_code_expires_at = null,
         updated_at = now()
   where singleton;
  return 'claimed';
end;
$$;

revoke all on function public.claim_platform_owner(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_platform_owner(uuid, text) to service_role;

-- Linking a GitHub installation to a workspace. The one-account check and the claim are one transaction
-- under a per-workspace lock, so two requests cannot both find the workspace empty and link two accounts.
create function public.claim_repository_connection(
  p_workspace_id uuid,
  p_installation_id bigint,
  p_account_login text,
  p_account_type text,
  p_status text,
  p_connected_by uuid
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_row public.repository_connections;
  v_other text;
begin
  perform pg_advisory_xact_lock(hashtextextended('repository_connections:' || p_workspace_id::text, 0));

  -- An installation or account the workspace already holds is a reconnect, also where it holds more than one.
  if not exists (
    select 1 from public.repository_connections
    where workspace_id = p_workspace_id and provider = 'github'
      and (installation_id = p_installation_id or lower(account_login) = lower(p_account_login))
  ) then
    select account_login into v_other
    from public.repository_connections
    where workspace_id = p_workspace_id and provider = 'github'
    order by created_at
    limit 1;
    if found then
      return jsonb_build_object('outcome', 'other_account', 'account_login', v_other);
    end if;
  end if;

  -- The unique (provider, installation_id) constraint lets one workspace win an installation.
  insert into public.repository_connections as c
    (workspace_id, provider, installation_id, account_login, account_type, status, connected_by)
  values
    (p_workspace_id, 'github', p_installation_id, p_account_login, p_account_type, p_status, p_connected_by)
  on conflict (provider, installation_id) do update
    set account_login = excluded.account_login,
        account_type = excluded.account_type,
        status = excluded.status,
        connected_by = excluded.connected_by,
        sync_error = null,
        last_synced_at = null,
        updated_at = now()
    where c.workspace_id = excluded.workspace_id
  returning * into v_row;

  if not found then
    return jsonb_build_object('outcome', 'claimed_elsewhere');
  end if;

  -- An account has one installation of an app, so an older ID for it was uninstalled while no webhook arrived.
  delete from public.repository_connections
  where workspace_id = p_workspace_id and provider = 'github'
    and lower(account_login) = lower(p_account_login) and id <> v_row.id;

  return jsonb_build_object('outcome', 'linked', 'connection', to_jsonb(v_row));
end;
$$;
revoke all on function public.claim_repository_connection(uuid, bigint, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.claim_repository_connection(uuid, bigint, text, text, text, uuid) to service_role;

-- Auth owns session lifetime. Never backfill from the gateway's user agent.
create schema if not exists private;
create table if not exists private.device_sessions (
  session_id uuid primary key references auth.sessions(id) on delete cascade,
  user_id uuid not null,
  device_label text check (char_length(device_label) between 1 and 64),
  last_active_at timestamptz not null
);
alter table private.device_sessions enable row level security;
revoke all on private.device_sessions from public, anon, authenticated, service_role;

-- One indexed join on the request path. Avoid even taking an update lock
-- on recent rows. The conflict predicate handles concurrent first requests.
create or replace function public.check_device_session(
  p_user uuid, p_current uuid, p_label text, p_touch boolean
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  last_seen timestamptz;
begin
  select d.last_active_at into last_seen
  from auth.sessions s left join private.device_sessions d
    on d.session_id = s.id and d.user_id = s.user_id
  where s.id = p_current and s.user_id = p_user
    and (s.not_after is null or s.not_after > now());
  if not found then return false; end if;

  if p_touch and (last_seen is null or last_seen <= now() - interval '5 minutes') then
    begin
      insert into private.device_sessions as d (session_id, user_id, device_label, last_active_at)
      values (p_current, p_user, p_label, now())
      on conflict (session_id) do update set last_active_at = excluded.last_active_at
      where d.user_id = excluded.user_id
        and d.last_active_at <= excluded.last_active_at - interval '5 minutes';
    exception when foreign_key_violation then
      -- A concurrent sign-out removed the parent before the first touch.
      return false;
    end;
  end if;
  return true;
end;
$$;

create or replace function public.list_device_sessions(
  p_user uuid, p_current uuid, p_after timestamptz, p_after_id uuid, p_limit integer
) returns table (
  id uuid, device_label text, created_at timestamptz, last_active_at timestamptz, activity_basis text
) language sql stable security definer set search_path = '' as $$
  with devices as (
    select s.id, coalesce(d.device_label, 'Unknown device') as label, s.created_at,
           coalesce(d.last_active_at, s.refreshed_at at time zone 'UTC', s.created_at) as active,
           case when d.last_active_at is not null then 'request'
                when s.refreshed_at is not null then 'refresh' else 'signIn' end as basis
    from auth.sessions s left join private.device_sessions d
      on d.session_id = s.id and d.user_id = s.user_id
    where s.user_id = p_user and (s.not_after is null or s.not_after > now())
  )
  select d.id, d.label, d.created_at, d.active, d.basis
  from devices d
  where exists (select 1 from devices where id = p_current)
    and (p_after_id is null or (d.id <> p_current and
         (p_after_id = p_current or (d.active, d.id) < (p_after, p_after_id))))
  order by (d.id = p_current) desc, d.active desc, d.id desc
  limit least(p_limit, 101);
$$;

-- A null target means all other devices. Check the caller again in this
-- transaction, including when the earlier request check raced a revocation.
create or replace function public.revoke_device_sessions(
  p_user uuid, p_current uuid, p_target uuid
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  revoked integer;
begin
  -- Concurrent requests must acquire the caller and target rows in the same order.
  perform id from auth.sessions
  where user_id = p_user and (p_target is null or id in (p_current, p_target))
  order by id for update;
  if not exists (
    select 1 from auth.sessions where id = p_current and user_id = p_user
      and (not_after is null or not_after > clock_timestamp())
  ) then return null; end if;
  delete from auth.sessions
  where user_id = p_user and id <> p_current and (p_target is null or id = p_target);
  get diagnostics revoked = row_count;
  return revoked;
end;
$$;

revoke all on function public.check_device_session(uuid, uuid, text, boolean),
  public.list_device_sessions(uuid, uuid, timestamptz, uuid, integer),
  public.revoke_device_sessions(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.check_device_session(uuid, uuid, text, boolean),
  public.list_device_sessions(uuid, uuid, timestamptz, uuid, integer),
  public.revoke_device_sessions(uuid, uuid, uuid) to service_role;

-- A person's own password change signs out their other devices and keeps this one, so Auth does it
-- with their own session. Auth asks for the current password only when its setting is on, and does
-- not say whether it is, so the API always checks it here first.
-- Null means this cannot be answered (no password, or a hash kind not handled), never "correct".
create or replace function public.check_account_password(p_user uuid, p_password text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case
    when encrypted_password like '$2a$%'
    then extensions.crypt(p_password, encrypted_password) = encrypted_password
  end
  from auth.users where id = p_user
$$;

revoke all on function public.check_account_password(uuid, text) from public, anon, authenticated;
grant execute on function public.check_account_password(uuid, text) to service_role;
