-- The API is the only deleter of policies. It checks admin membership and then
-- deletes with the service role, so non-admins cannot delete policies via REST.
revoke delete on table public.policies from anon, authenticated;
drop policy if exists "Workspace members can delete policies" on public.policies;
