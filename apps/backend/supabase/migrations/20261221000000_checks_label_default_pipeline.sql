-- Rename "Checks" to "Pipeline" by default for new profiles; existing rows keep their saved choice.
alter table public.profiles
  alter column checks_label set default 'pipeline';

-- Rollback:
--   alter table public.profiles alter column checks_label set default 'checks';
