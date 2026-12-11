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
