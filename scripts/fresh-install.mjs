// A database that has just been created starts with registration closed: only the setup code can
// create the first account. A database that already existed keeps whatever it has stored.
//
// Nothing calls this yet. It is turned on together with the setup screens that can open registration
// again: before starting the database, `noteFreshDatabase(marker, databaseExists(projectId))`; after
// the migrations and before the API runs, `await finishFreshInstall(marker, ...)`.
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync, writeFileSync } from 'node:fs'

const listVolumes = () => spawnSync('docker', ['volume', 'ls', '--quiet'], { encoding: 'utf8' })

// Anything unclear counts as existing: closing registration on a server that has people is worse than
// leaving a new one as it was.
export function databaseExists(projectId, list = listVolumes) {
  const volumes = list()
  return !projectId || volumes.status !== 0 || volumes.stdout.split(/\r?\n/).includes(`supabase_db_${projectId}`)
}

// Remembered in a file, so a start that fails after creating the database still closes it next time.
export function noteFreshDatabase(marker, databaseExisted) {
  if (!databaseExisted) writeFileSync(marker, '')
}

/** Stores openRegistration off and checks it is stored. Throws rather than start an open server. */
export async function finishFreshInstall(marker, { apiUrl, serviceKey }, fetcher = fetch) {
  if (!existsSync(marker)) return false
  const table = `${apiUrl}/rest/v1/feature_flags`
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' }
  const stored = await fetcher(`${table}?on_conflict=key`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ key: 'openRegistration', enabled: false }),
  })
  if (!stored.ok) throw new Error(`Could not close registration on the new database (HTTP ${stored.status}).`)
  const read = await fetcher(`${table}?key=eq.openRegistration&select=enabled`, { headers })
  const rows = read.ok ? await read.json() : []
  if (rows[0]?.enabled !== false) throw new Error('Registration is not stored as closed on the new database.')
  rmSync(marker)
  return true
}
