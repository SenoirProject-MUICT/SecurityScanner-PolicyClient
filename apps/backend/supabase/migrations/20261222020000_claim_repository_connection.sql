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
