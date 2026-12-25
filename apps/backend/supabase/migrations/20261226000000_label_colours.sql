-- A stored colour and description for each label, and a library record for every label in use.
-- Only the API writes labels and policies (service role); nothing here grants a client role anything.

-- The colour the client derived from a name (libs/labels/tone.ts), so existing labels keep their
-- colour family: its sage is stored as green and its violet as purple. ICU lowercases the way
-- JavaScript does.
create or replace function public.label_color_for_name(p_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_name text := lower(p_name collate "und-x-icu");
  v_code bigint;
  v_hash bigint := 0;
begin
  for i in 1..char_length(v_name) loop
    v_code := ascii(substr(v_name, i, 1));
    -- JavaScript's charCodeAt reads the first half of a surrogate pair.
    if v_code > 65535 then
      v_code := 55296 + (v_code - 65536) / 1024;
    end if;
    v_hash := (v_hash * 31 + v_code) % 4294967296;
  end loop;
  return (array['green', 'blue', 'purple', 'amber', 'rose', 'teal'])[v_hash % 6 + 1];
end;
$$;
revoke all on function public.label_color_for_name(text) from public, anon, authenticated;
grant execute on function public.label_color_for_name(text) to service_role;

alter table public.policy_labels
  add column if not exists color text,
  add column if not exists description text not null default '';

update public.policy_labels
set color = public.label_color_for_name(name)
where color is null;

alter table public.policy_labels alter column color set not null;
alter table public.policy_labels
  drop constraint if exists policy_labels_color_check,
  drop constraint if exists policy_labels_description_check;
alter table public.policy_labels
  add constraint policy_labels_color_check
    check (color in ('green', 'teal', 'blue', 'purple', 'rose', 'amber', 'grey')),
  add constraint policy_labels_description_check check (char_length(description) <= 140);

create or replace function public.default_policy_label_color()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.color := coalesce(new.color, public.label_color_for_name(new.name));
  return new;
end;
$$;
revoke all on function public.default_policy_label_color() from public, anon, authenticated;

drop trigger if exists default_policy_label_color on public.policy_labels;
create trigger default_policy_label_color
  before insert on public.policy_labels
  for each row execute function public.default_policy_label_color();

-- A saved policy's labels that the library does not have get a record. A spelling that differs
-- only in capitals from a library label is that label (the unique index on lower(name)).
create or replace function public.add_missing_policy_labels()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.policy_labels (workspace_id, owner_id, created_by, name)
  select
    new.workspace_id,
    -- The person saving, where update_policy_with_version names them; else the policy's creator.
    coalesce(nullif(current_setting('policydesk.version_actor_id', true), '')::uuid, new.owner_id),
    coalesce(
      nullif(current_setting('policydesk.version_actor_name', true), ''),
      new.created_by,
      'Unknown member'
    ),
    used.label
  from unnest(new.labels) with ordinality as used(label, position)
  where char_length(used.label) between 2 and 32 and btrim(used.label) <> ''
  order by used.position
  on conflict do nothing;
  return null;
end;
$$;
revoke all on function public.add_missing_policy_labels() from public, anon, authenticated;

drop trigger if exists add_missing_policy_labels on public.policies;
create trigger add_missing_policy_labels
  after insert or update of labels on public.policies
  for each row execute function public.add_missing_policy_labels();

-- Records for the labels that so far exist only on policies. Among spellings that differ only in
-- capitals, the most used one names the record. Policies are not rewritten.
insert into public.policy_labels (workspace_id, owner_id, created_by, name)
select distinct on (used.workspace_id, lower(used.label))
  used.workspace_id, used.owner_id, coalesce(used.created_by, 'Unknown member'), used.label
from (
  select
    policy.workspace_id, policy.owner_id, policy.created_by, policy.created_at, policy.id, item.label,
    count(*) over (partition by policy.workspace_id, item.label) as uses
  from public.policies as policy
  cross join unnest(policy.labels) as item(label)
  where char_length(item.label) between 2 and 32 and btrim(item.label) <> ''
) as used
order by used.workspace_id, lower(used.label), used.uses desc, used.created_at, used.id
on conflict do nothing;

-- Name, colour and description change together or not at all. A null leaves the value as it is.
create or replace function public.update_policy_label(
  p_workspace_id uuid,
  p_label_id uuid,
  p_new_name text,
  p_color text default null,
  p_description text default null
)
returns setof public.policy_labels
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.rename_policy_label(p_workspace_id, p_label_id, p_new_name);
  if not found then
    return;
  end if;

  return query
    update public.policy_labels
    set color = coalesce(p_color, color),
        description = coalesce(p_description, description)
    where id = p_label_id and workspace_id = p_workspace_id
    returning *;
end;
$$;
revoke all on function public.update_policy_label(uuid, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.update_policy_label(uuid, uuid, text, text, text) to service_role;
