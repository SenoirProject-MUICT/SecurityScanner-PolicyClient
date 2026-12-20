-- How the API's service role reaches public.api_keys, spelled out instead of relying on whatever
-- default privileges a project happens to have (a hosted project without them would otherwise
-- answer "permission denied" to the API, and one with them would hand over more than needed).
--
-- Minimal: the API reads, creates and updates (revoke, last use) keys. It never deletes one:
-- revoked keys stay as history, and deleting a workspace or user cascades through the foreign
-- keys, which Postgres runs with the table owner's rights. anon and authenticated keep nothing.
revoke all on public.api_keys from anon, authenticated, service_role;
grant select, insert, update on public.api_keys to service_role;

-- Look a key up by its SHA-256 through a function the API calls with POST, so the digest travels
-- in a request body and never in a URL (a proxy or request log could keep a URL).
create function public.find_api_key(p_key_hash text)
returns setof public.api_keys
language sql
stable
security invoker
set search_path = ''
rows 1
as $$
  select * from public.api_keys where key_hash = p_key_hash;
$$;

-- Record that a key was used. One atomic statement that only moves last_used_at forward and at
-- most once every 5 minutes, using the database's clock, so a slow request that finishes late
-- cannot write an older time over a newer one.
create function public.touch_api_key(p_key_id uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.api_keys
  set last_used_at = now()
  where id = p_key_id
    and (last_used_at is null or last_used_at < now() - interval '5 minutes');
$$;

revoke all on function public.find_api_key(text), public.touch_api_key(uuid)
  from public, anon, authenticated;
grant execute on function public.find_api_key(text), public.touch_api_key(uuid) to service_role;
