import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'

function query(sql: string) {
  try {
    return execFileSync('docker', ['compose', '-f', 'deploy/compose.yml', 'exec', '-T', 'db',
      'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-c', sql],
    { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
  } catch (error) {
    const status = (error as { status?: number | null }).status ?? 'unknown'
    console.log(`SAFE: migrations.apply psql failed exit=${status}`)
    throw new Error(`SAFE: psql failed exit=${status}`)
  }
}

test('every migration is recorded and REST knows the public tables @regression', async () => {
  const versions = readdirSync('apps/backend/supabase/migrations')
    .filter(file => file.endsWith('.sql')).map(file => file.split('_')[0]).sort()
  expect(versions.length).toBeGreaterThan(0)
  const recorded = query('select version from supabase_migrations.schema_migrations order by version')
  if (recorded.length !== versions.length || recorded.some((v, i) => v !== versions[i])) {
    const missing = versions.filter(v => !recorded.includes(v))
    const extra = recorded.filter(v => !versions.includes(v))
    console.log(`SAFE: migrations.apply version mismatch expected=${versions.length} received=${recorded.length} missing=${missing.join(',') || 'none'} extra=${extra.join(',') || 'none'}`)
  }
  expect(recorded).toEqual(versions)

  const tables = query(`select relname from pg_class where relnamespace = 'public'::regnamespace
    and relkind in ('r','p') and has_table_privilege('service_role', oid, 'select')`)
  if (!tables.includes('workspaces')) {
    console.log(`SAFE: migrations.apply workspaces missing tables=${tables.length}`)
  }
  expect(tables).toContain('workspaces')
  const restIp = process.env.STACK_REST_IP ?? ''
  if (!/^[0-9]+(\.[0-9]+){3}$/.test(restIp)) {
    console.log('SAFE: migrations.apply STACK_REST_IP missing or invalid')
    throw new Error('SAFE: STACK_REST_IP missing or invalid')
  }
  // Reach REST only on the runner's private bridge. Never include request headers in failures.
  for (const table of tables) {
    let response: Response
    try {
      response = await fetch(`http://${restIp}:3000/${encodeURIComponent(table)}?limit=0`, {
        method: 'HEAD', headers: { Authorization: 'Bearer ' + process.env.SERVICE_ROLE_KEY },
      })
    } catch (error) {
      const err = error as { name?: string; cause?: { code?: string } }
      console.log(`SAFE: migrations.apply rest fetch failed table=${table} name=${err.name ?? 'Error'} code=${err.cause?.code ?? 'none'}`)
      throw new Error(`SAFE: rest fetch failed table=${table} code=${err.cause?.code ?? 'none'}`)
    }
    if (!response.ok) {
      console.log(`SAFE: migrations.apply rest non-ok table=${table} status=${response.status}`)
    }
    expect(response.ok, table + ' HTTP ' + response.status).toBe(true)
  }
})
