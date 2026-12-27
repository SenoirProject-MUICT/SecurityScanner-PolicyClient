-- A person's own password change signs out their other devices and keeps this one, so Auth does it
-- with their own session. Auth saves it unchecked unless its "require current password" setting is
-- on, and does not say whether it is. The API therefore checks the current password here first.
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
