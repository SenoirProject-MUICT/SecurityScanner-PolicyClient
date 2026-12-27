import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { databaseExists, finishFreshInstall, noteFreshDatabase } from './fresh-install.mjs'

const stack = { apiUrl: 'http://127.0.0.1:1', serviceKey: 'service' }

function folder(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'fresh-install-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, '.fresh-install')
}

// The stored feature_flags rows, behind the two requests the script makes.
function database({ keeps = true } = {}) {
  const rows = []
  const calls = []
  const fetcher = async (url, options = {}) => {
    calls.push(options.method ?? 'GET')
    if (options.method === 'POST' && keeps) rows.push(JSON.parse(options.body))
    return { ok: true, status: 200, json: async () => rows }
  }
  return { rows, calls, fetcher }
}

test('a database that already existed is left alone', async (t) => {
  const marker = folder(t)
  const db = database()
  noteFreshDatabase(marker, true)

  assert.equal(await finishFreshInstall(marker, stack, db.fetcher), false)
  assert.deepEqual(db.calls, [])
})

test('a new database stores registration off and reads it back', async (t) => {
  const marker = folder(t)
  const db = database()
  noteFreshDatabase(marker, false)

  assert.equal(await finishFreshInstall(marker, stack, db.fetcher), true)
  assert.deepEqual(db.rows, [{ key: 'openRegistration', enabled: false }])
  assert.deepEqual(db.calls, ['POST', 'GET'])
  assert.equal(existsSync(marker), false)
})

test('a new database is still remembered after a start that failed', async (t) => {
  const marker = folder(t)
  noteFreshDatabase(marker, false)
  // The next start finds the volume, but registration was never stored off.
  noteFreshDatabase(marker, true)
  const unsaved = database({ keeps: false })

  await assert.rejects(finishFreshInstall(marker, stack, unsaved.fetcher), /registration/i)
  assert.equal(existsSync(marker), true)
})

test('a refused write stops the start', async (t) => {
  const marker = folder(t)
  noteFreshDatabase(marker, false)
  const refused = async () => ({ ok: false, status: 401, json: async () => ({}) })

  await assert.rejects(finishFreshInstall(marker, stack, refused), /401/)
  assert.equal(existsSync(marker), true)
})

test('only a volume that is clearly missing counts as a new database', () => {
  const listing = (status, stdout) => () => ({ status, stdout })

  assert.equal(databaseExists('zentra', listing(0, 'other\nsupabase_db_zentra\n')), true)
  assert.equal(databaseExists('zentra', listing(0, 'supabase_db_zentra-copy\n')), false)
  assert.equal(databaseExists('zentra', listing(1, '')), true)
  assert.equal(databaseExists(undefined, listing(0, '')), true)
})
