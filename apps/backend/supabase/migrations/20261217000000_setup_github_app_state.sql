-- Lets the Platform owner start a GitHub App setup with no workspace (the first-run wizard).
-- Additive: existing rows keep their workspace and get origin 'workspace'.
alter table public.github_app_setup_states
  alter column workspace_id drop not null,
  add column if not exists origin text not null default 'workspace';  -- constant default: metadata-only

alter table public.github_app_setup_states
  add constraint github_app_setup_states_origin_workspace_check
  check (
    (origin = 'workspace' and workspace_id is not null)
    or (origin = 'setup' and workspace_id is null)
  ) not valid;
alter table public.github_app_setup_states
  validate constraint github_app_setup_states_origin_workspace_check;  -- every existing row has a workspace

-- Down (manual): delete from public.github_app_setup_states where origin = 'setup';
--   alter table public.github_app_setup_states drop constraint github_app_setup_states_origin_workspace_check,
--     drop column origin, alter column workspace_id set not null;
