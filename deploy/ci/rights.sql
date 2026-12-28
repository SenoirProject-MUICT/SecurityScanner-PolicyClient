-- Resolve names rather than comparing cluster-local OIDs. Each row is one JSON
-- record, including objects on which the role has no rights at all.
set search_path = pg_catalog;
with roles as (
  select oid, rolname, rolbypassrls, rolsuper from pg_roles
  where rolname in ('anon', 'authenticated', 'service_role')
), schemas as (
  select oid, nspname from pg_namespace
  where nspname in ('public', 'auth', 'storage', 'zentra_admission', 'zentra_invites', 'zentra_proofs', 'zentra_joins')
), relations as (
  select n.nspname, c.* from pg_class c join schemas n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
)
select json_build_array('schema', n.nspname, r.rolname, r.rolbypassrls, r.rolsuper,
                        has_schema_privilege(r.oid, n.oid, 'USAGE'),
                        has_schema_privilege(r.oid, n.oid, 'CREATE'))
from schemas n cross join roles r
union all
select json_build_array('table', c.nspname, r.rolname, c.relname, priv,
                        has_table_privilege(r.oid, c.oid, priv),
                        has_table_privilege(r.oid, c.oid, priv || ' WITH GRANT OPTION'))
from relations c cross join roles r
cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) priv
where c.relkind <> 'S'
union all
select json_build_array('sequence', c.nspname, r.rolname, c.relname, priv,
                        has_sequence_privilege(r.oid, c.oid, priv),
                        has_sequence_privilege(r.oid, c.oid, priv || ' WITH GRANT OPTION'))
from relations c cross join roles r
cross join unnest(array['SELECT','UPDATE','USAGE']) priv
where c.relkind = 'S'
union all
select json_build_array('function', n.nspname, r.rolname, p.oid::regprocedure::text,
                        has_function_privilege(r.oid, p.oid, 'EXECUTE'),
                        has_function_privilege(r.oid, p.oid, 'EXECUTE WITH GRANT OPTION'))
from pg_proc p join schemas n on n.oid = p.pronamespace cross join roles r
union all
-- Global ACLs can replace built-in defaults (including PUBLIC execute).
-- Preserve even an empty global override, and include inherited grants.
select json_build_array('default', coalesce(n.nspname, '*'), r.rolname,
                        pg_get_userbyid(d.defaclrole), d.defaclobjtype,
                        a.privilege_type, a.is_grantable)
from pg_default_acl d left join schemas n on n.oid = d.defaclnamespace
cross join roles r
left join lateral aclexplode(d.defaclacl) a
  on case when a.grantee = 0 then true else pg_has_role(r.oid, a.grantee, 'USAGE') end
where (d.defaclnamespace = 0 or n.oid is not null) and d.defaclobjtype in ('r', 'S', 'f')
union all
select json_build_array('rls', c.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity,
                        pg_get_userbyid(c.relowner))
from relations c where c.relkind in ('r', 'p')
union all
select json_build_array('policy', p.schemaname, p.tablename, p.policyname,
                        p.permissive, p.cmd, array(select unnest(p.roles) order by 1),
                        p.qual, p.with_check)
from pg_policies p join schemas n on n.nspname = p.schemaname;
