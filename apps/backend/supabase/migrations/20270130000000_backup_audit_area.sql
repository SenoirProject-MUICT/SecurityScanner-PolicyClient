-- KAN-147 (I9): Allow backup and restore entries in the platform audit log.
--
-- Keeps all existing areas from 20270127000000_announcements.sql (and preserves parity with
-- deploy/ci/rights.sql: no new tables, grants, or policies). If an in-flight migration adds
-- another area before merge, keep all entries in the check list.
alter table public.platform_audit_log drop constraint platform_audit_log_area_check;
alter table public.platform_audit_log add constraint platform_audit_log_area_check check (
  area in ('update', 'github', 'limits', 'flags', 'maintenance', 'owner', 'scanner', 'email',
           'accounts', 'announcements', 'backup'));
