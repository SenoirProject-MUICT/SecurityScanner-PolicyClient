-- Normalize workspace membership emails to lowercase so exact equality lookups
-- match addresses case-insensitively without pattern matching.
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
