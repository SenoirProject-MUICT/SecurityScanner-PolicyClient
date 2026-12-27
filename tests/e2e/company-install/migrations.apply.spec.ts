import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'

function query(sql: string) {
  return execFileSync('docker', ['compose', '-f', 'deploy/compose.yml', 'exec', '-T', 'db',
    'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-c', sql],
  { encoding: 'utf8' }).trim().split('\n')
}

test('every migration is recorded and REST knows the public tables @regression', async () => {
  const versions = readdirSync('apps/backend/supabase/migrations')
    .filter(file => file.endsWith('.sql')).map(file => file.split('_')[0]).sort()
  expect(versions.length).toBeGreaterThan(0)
  expect(query('select version from supabase_migrations.schema_migrations order by version')).toEqual(versions)

  const tables = query(`select relname from pg_class where relnamespace = 'public'::regnamespace
    and relkind in ('r','p') and has_table_privilege('service_role', oid, 'select')`)
  expect(tables).toContain('workspaces')
  // Reach REST only on the runner's private bridge. Never include request headers in failures.
  for (const table of tables) {
    const response = await fetch(`http://${process.env.STACK_REST_IP}:3000/${encodeURIComponent(table)}?limit=0`, {
      method: 'HEAD', headers: { Authorization: 'Bearer ' + process.env.SERVICE_ROLE_KEY },
    })
    expect(response.ok, table + ' HTTP ' + response.status).toBe(true)
  }
})
