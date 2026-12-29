import assert from 'node:assert/strict'
import { test } from 'node:test'
import { databaseChangesSection, ensureDatabaseHeading, hasDatabaseHeading } from './notes.mjs'

test('hasDatabaseHeading finds the heading the app looks for', () => {
  for (const text of [
    '## Database changes',
    '### ⚠️ Database changes',
    '# database changes',
    'Text\n\n## ⚠️ Database changes\n\nmore',
    '####  Database changes\n',
  ]) assert.equal(hasDatabaseHeading(text), true, text)
  for (const text of ['', 'Database changes were made', 'Notes about database changes', '# Changes to the database', '## Warning: Database changes']) {
    assert.equal(hasDatabaseHeading(text), false, text)
  }
})

test('databaseChangesSection lists each added migration by file name', () => {
  assert.equal(databaseChangesSection([]), '')
  const section = databaseChangesSection([
    'apps/backend/supabase/migrations/20260101000000_first.sql',
    '20260102000000_second.sql',
  ])
  assert.match(section, /^## ⚠️ Database changes\n\n/)
  assert.match(section, /- `20260101000000_first\.sql`/)
  assert.match(section, /- `20260102000000_second\.sql`/)
  assert.doesNotMatch(section, /apps\/backend/)
  assert.match(section, /updater backs up a local database/i)
})

test('ensureDatabaseHeading adds the section only when migrations were added and it is missing', () => {
  const files = ['20260101000000_first.sql']
  const plain = 'A short summary for users.\n\n- One change'
  const added = ensureDatabaseHeading(plain, files)
  assert.equal(added.changed, true)
  assert.ok(added.notes.startsWith(plain))
  assert.match(added.notes, /\n\n## ⚠️ Database changes\n\n/)
  assert.match(added.notes, /- `20260101000000_first\.sql`/)

  const empty = ensureDatabaseHeading('', files)
  assert.equal(empty.changed, true)
  assert.match(empty.notes, /^## ⚠️ Database changes/)

  const already = 'Summary\n\n## Database changes\n\n- already listed'
  assert.deepEqual(ensureDatabaseHeading(already, files), { notes: already, changed: false })

  assert.deepEqual(ensureDatabaseHeading(plain, []), { notes: plain, changed: false })
  assert.deepEqual(ensureDatabaseHeading('', []), { notes: '', changed: false })
})

test('the Database changes heading stays inside the 20000-character prefix the app scans', () => {
  const files = ['20260101000000_first.sql']
  const long = `${'x'.repeat(20000)}\n`
  const result = ensureDatabaseHeading(long, files)
  assert.equal(result.changed, true)
  const heading = result.notes.indexOf('## ⚠️ Database changes')
  assert.ok(heading >= 0 && heading < 20000, `heading at ${heading}`)
  assert.ok(result.notes.includes('- `20260101000000_first.sql`'))
  assert.ok(result.notes.includes('x'.repeat(20000)))

  const manualFar = `${'y'.repeat(20050)}\n\n## Database changes\n\n- mine\n`
  const moved = ensureDatabaseHeading(manualFar, files)
  assert.equal(moved.changed, true)
  assert.ok(moved.notes.indexOf('## ⚠️ Database changes') < 20000)
  assert.ok(moved.notes.includes('- mine'))
  assert.ok(moved.notes.includes('y'.repeat(20050)))

  const alreadyPrefix = `## Database changes\n\n- mine\n\n${'z'.repeat(20000)}`
  assert.deepEqual(ensureDatabaseHeading(alreadyPrefix, files), { notes: alreadyPrefix, changed: false })
})
