-- Invitations wait for the invited account to accept them: the API inserts
-- memberships with status 'invited', and only the invited account's own
-- accept action makes them active. Existing memberships are untouched — the
-- new column is nullable, no row changes, and no status is rewritten.

-- Who sent each invitation, so the invited account can see who invited them.
alter table public.workspace_memberships
  add column if not exists invited_by uuid references auth.users(id) on delete set null;

-- The API's service role is the only writer of memberships; RLS already denies
-- every client write (there are no insert/update/delete policies). Revoke the
-- grants too, so a future permissive policy cannot reopen the table, and
-- TRUNCATE — which row level security never covers — stays out of reach.
revoke insert, update, delete, truncate on table public.workspace_memberships
  from anon, authenticated;
