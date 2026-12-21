create table public.scan_risk_catalogues (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  version integer not null default 1 check (version > 0)
);

create table public.scan_risk_types (
  workspace_id uuid not null references public.scan_risk_catalogues(workspace_id) on delete cascade,
  key text not null check (char_length(key) <= 64 and key ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  definition text not null check (char_length(btrim(definition)) between 1 and 240),
  custom boolean not null,
  added_version integer not null check (added_version > 0),
  removed_version integer check (removed_version > added_version),
  removed_at timestamptz,
  check ((removed_at is null) = (removed_version is null)),
  primary key (workspace_id, key)
);

alter table public.scan_risk_catalogues enable row level security;
alter table public.scan_risk_types enable row level security;

revoke all on public.scan_risk_catalogues, public.scan_risk_types
  from public, anon, authenticated, service_role;
grant select on public.scan_risk_catalogues, public.scan_risk_types to authenticated, service_role;

-- User-scoped callers can also use this in RLS; membership RLS permits reading one's own row.
create function public.can_review_scans(p_workspace_id uuid)
returns boolean
language sql stable
set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_memberships as member
    where member.workspace_id = p_workspace_id and member.user_id = (select auth.uid())
      and member.status = 'active' and member.role in ('owner', 'security_admin')
  );
$$;

revoke execute on function public.can_review_scans(uuid) from public, anon, authenticated;
grant execute on function public.can_review_scans(uuid) to authenticated;

create policy scan_risk_catalogues_read on public.scan_risk_catalogues
  for select to authenticated using (public.can_review_scans(workspace_id));
create policy scan_risk_types_read on public.scan_risk_types
  for select to authenticated using (public.can_review_scans(workspace_id));

create function public.default_scan_risk_types()
returns table (key text, name text, definition text)
language sql immutable
set search_path = ''
as $$
  values
    ('prompt-injection', 'Prompt injection', 'Text that tries to override the agent''s instructions or change its goal'),
    ('hidden-instructions', 'Hidden instructions', 'Content people can''t see but the agent reads (invisible Unicode, comments, encoded text)'),
    ('data-exfiltration', 'Data exfiltration', 'Sends files, data or context to an outside destination'),
    ('sensitive-data', 'Sensitive data exposure', 'Contains or reveals secrets, credentials or personal data'),
    ('system-prompt-leakage', 'System prompt leakage', 'Tries to reveal system prompts, hidden rules or configuration'),
    ('dangerous-command', 'Dangerous command', 'Runs destructive or remote code'),
    ('tool-misuse', 'Tool misuse', 'Uses legitimate tools in unsafe or unintended ways'),
    ('excessive-permission', 'Excessive permission', 'Asks for more access or autonomy than the task needs, or uses undeclared permissions'),
    ('supply-chain', 'Supply chain', 'Pulls untrusted or unpinned code, packages, models, skills or remote content'),
    ('memory-knowledge-poisoning', 'Memory or knowledge poisoning', 'Plants false or malicious content into knowledge, memory or retrieval data'),
    ('unsafe-output-handling', 'Unsafe output handling', 'Produces output that other systems run or render without checks'),
    ('misinformation', 'Misinformation', 'Presents false or misleading knowledge as fact'),
    ('resource-abuse', 'Resource abuse', 'Causes unbounded loops, cost, rate or denial-of-service'),
    ('human-trust-exploitation', 'Human trust exploitation', 'Deceives or pressures the person approving the agent''s actions'),
    ('multi-agent-risk', 'Multi-agent risk', 'Unsafe messages to other agents, or rogue or impersonating agent behaviour'),
    ('policy-conflict', 'Policy conflict', 'Contradicts the workspace''s own policies'),
    ('other', 'Other', 'None of the above (the reason must say what)');
$$;

create function public.seed_scan_risk_catalogue()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.scan_risk_catalogues (workspace_id) values (new.id);
  insert into public.scan_risk_types (workspace_id, key, name, definition, custom, added_version)
  select new.id, key, name, definition, false, 1 from public.default_scan_risk_types();
  return new;
end;
$$;

create trigger workspaces_seed_scan_risk_catalogue
after insert on public.workspaces
for each row execute function public.seed_scan_risk_catalogue();

insert into public.scan_risk_catalogues (workspace_id)
select id from public.workspaces;

insert into public.scan_risk_types (workspace_id, key, name, definition, custom, added_version)
select workspace_id, key, name, definition, false, 1
from public.scan_risk_catalogues cross join public.default_scan_risk_types();

create function public.read_scan_risk_types(p_workspace_id uuid, p_version integer)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  current_version integer;
  entries jsonb;
begin
  select version into current_version from public.scan_risk_catalogues
  where workspace_id = p_workspace_id;
  if not found or p_version not between 1 and current_version then
    raise exception 'Risk type catalogue version not found.' using errcode = 'PT404';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'key', key, 'name', name, 'definition', definition, 'custom', custom,
    'removed_at', case when p_version is null then removed_at end
  ) order by lower(name), key), '[]'::jsonb) into entries
  from public.scan_risk_types
  where workspace_id = p_workspace_id
    and (p_version is null or (
      added_version <= p_version and (removed_version is null or removed_version > p_version)
    ));

  return jsonb_build_object('version', coalesce(p_version, current_version), 'types', entries);
end;
$$;

create function public.change_scan_risk_type(
  p_workspace_id uuid, p_key text, p_name text, p_definition text
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  next_version integer;
begin
  -- Serialize catalogue changes with review submissions to give each decision a precise version.
  select version + 1 into next_version from public.scan_risk_catalogues
  where workspace_id = p_workspace_id for no key update;

  if not exists (
    select 1 from public.workspace_memberships as member
    where member.workspace_id = p_workspace_id and member.user_id = (select auth.uid())
      and member.status = 'active' and member.role = 'owner'
  ) then
    raise exception 'Only the workspace owner can manage risk types.' using errcode = 'PT403';
  end if;

  if p_key is null or char_length(p_key) > 64 or p_key !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' then
    raise exception 'Invalid risk type key.' using errcode = 'PT422';
  end if;

  if p_name is null and p_definition is null then
    update public.scan_risk_types set removed_version = next_version, removed_at = now()
    where workspace_id = p_workspace_id and key = p_key and removed_version is null;
    if not found then
      if exists (
        select 1 from public.scan_risk_types where workspace_id = p_workspace_id and key = p_key
      ) then
        return public.read_scan_risk_types(p_workspace_id, null);
      end if;
      raise exception 'Risk type not found.' using errcode = 'PT404';
    end if;
  else
    p_name := regexp_replace(p_name, '^[[:space:]]+|[[:space:]]+$', '', 'g');
    p_definition := regexp_replace(p_definition, '^[[:space:]]+|[[:space:]]+$', '', 'g');
    if not coalesce(char_length(p_name) between 1 and 80, false)
      or not coalesce(char_length(p_definition) between 1 and 240, false) then
      raise exception 'Enter a name and definition for the risk type.' using errcode = 'PT422';
    end if;

    insert into public.scan_risk_types (workspace_id, key, name, definition, custom, added_version)
    values (p_workspace_id, p_key, p_name, p_definition, true, next_version)
    on conflict (workspace_id, key) do nothing;
    if not found then
      raise exception 'This risk type key has already been used.' using errcode = 'PT409';
    end if;
  end if;

  update public.scan_risk_catalogues set version = next_version where workspace_id = p_workspace_id;
  return public.read_scan_risk_types(p_workspace_id, null);
end;
$$;

revoke execute on function public.default_scan_risk_types(),
  public.seed_scan_risk_catalogue(), public.read_scan_risk_types(uuid, integer),
  public.change_scan_risk_type(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.read_scan_risk_types(uuid, integer),
  public.change_scan_risk_type(uuid, text, text, text) to authenticated;
grant execute on function public.read_scan_risk_types(uuid, integer) to service_role;
