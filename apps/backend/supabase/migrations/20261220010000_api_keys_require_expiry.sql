-- Product decision (20 Dec 2026): every API key must expire (default 90 days, at most 730).
-- Idempotent on purpose: it also fixes a database that already applied the first api_keys
-- migration while keys without an expiry could be created.
--
-- Backfill: any key without an expiry gets created_at + 90 days. Keys already older than that
-- become expired at once, which is the intended outcome of the new rule; revoked rows keep their
-- revoked_at and only gain a date.
update public.api_keys
set expires_at = created_at + interval '90 days'
where expires_at is null;

alter table public.api_keys alter column expires_at set not null;

-- At most 731 days after creation: 730 days from the API's clock, plus a day of slack so a small
-- clock difference between the API and the database can never refuse a legitimate key. A date in
-- the past is allowed (that is an expired key), so tests and operators can expire a key by hand.
alter table public.api_keys
  add constraint api_keys_expiry_within_limit
  check (expires_at <= created_at + interval '731 days');

-- Only unexpired keys count towards the cap of 25 (expires_at can no longer be null).
create or replace function public.enforce_api_key_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('api_keys:' || new.workspace_id::text, 0));
  if (
    select count(*)
    from public.api_keys k
    where k.workspace_id = new.workspace_id
      and k.revoked_at is null
      and k.expires_at > now()
  ) >= 25 then
    raise exception 'A workspace can hold 25 active API keys.' using errcode = 'PT409';
  end if;
  return new;
end;
$$;
