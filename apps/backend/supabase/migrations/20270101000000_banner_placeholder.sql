-- A tiny blurred copy of the workspace banner, shown while the real one loads. The API writes it
-- together with banner_url (client roles cannot write workspaces). It stays null for transparent
-- banners and for banners uploaded before pictures were converted.
--
-- Changing this column alone writes no audit entry: workspace.banner_changed follows banner_url.
alter table public.workspaces add column if not exists banner_placeholder text;

alter table public.workspaces drop constraint if exists workspaces_banner_placeholder_check;
alter table public.workspaces add constraint workspaces_banner_placeholder_check check (
  banner_placeholder is null
  or (banner_placeholder like 'data:image/webp;base64,%' and char_length(banner_placeholder) <= 2000)
);

-- Rollback:
--   alter table public.workspaces drop column if exists banner_placeholder;
