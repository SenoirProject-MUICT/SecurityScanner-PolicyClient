// Tests for scripts/check-migration-order.mjs. Run with: node --test scripts/check-migration-order.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findDuplicateVersions, findOutOfOrderAdditions, migrationTimestamp, MIGRATIONS, newestMigration } from './check-migration-order.mjs'

const file = (name) => `${MIGRATIONS}/${name}`

test('migrationTimestamp reads the timestamp of a migration name', () => {
  assert.equal(migrationTimestamp('20261214120000_roles.sql'), '20261214120000')
  assert.equal(migrationTimestamp(file('20261214000000_profile_and_workspace_images.sql')), '20261214000000')
  assert.equal(migrationTimestamp('roles.sql'), null)
})

test('newestMigration picks the newest file and tolerates strange names', () => {
  const files = [file('20261018000000_initial_schema.sql'), file('20261214000000_profile_and_workspace_images.sql')]
  assert.deepEqual(newestMigration(files), { file: files[1], timestamp: '20261214000000' })
  assert.deepEqual(newestMigration([file('notes.txt')]), null)
  assert.deepEqual(newestMigration([]), null)
})

test('findOutOfOrderAdditions flags only added files older than the newest on the base branch', () => {
  const base = [file('20261018000000_initial_schema.sql'), file('20261214000000_profile_and_workspace_images.sql')]
  const older = findOutOfOrderAdditions({ added: [file('20261213000000_roles.sql')], base })
  assert.deepEqual(older, [file('20261213000000_roles.sql')])
  // Newer than the newest on the base branch, equal to it, unnamed, or already there: all fine.
  assert.deepEqual(findOutOfOrderAdditions({ added: [file('20261214120000_roles.sql')], base }), [])
  assert.deepEqual(findOutOfOrderAdditions({ added: [file('20261214000000_other.sql')], base }), [])
  assert.deepEqual(findOutOfOrderAdditions({ added: [file('legacy.sql')], base }), [])
  assert.deepEqual(findOutOfOrderAdditions({ added: base, base }), [])
  assert.deepEqual(findOutOfOrderAdditions({ added: [file('20261213000000_roles.sql')], base: [] }), [])
})

test('findDuplicateVersions reports files that share a version', () => {
  const a = file('20261217000000_one.sql')
  const b = file('20261217000000_two.sql')
  assert.deepEqual(findDuplicateVersions([a, b, file('20261217000100_three.sql')]), [{ timestamp: '20261217000000', files: [a, b] }])
  assert.deepEqual(findDuplicateVersions([a, file('20261217000100_three.sql'), file('notes.txt')]), [])
})

test('the command fails when two migrations share a version, even on existing files', (t) => {
  const repo = repository(t)
  write(repo, '20261214000000_second_with_same_version.sql')
  const result = run(repo)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /20261214000000/)
})

test('the command fails on a pull request that adds an older migration, tracked or committed', (t) => {
  const repo = repository(t)
  write(repo, '20261213000000_too_old.sql')
  const tracked = run(repo)
  assert.equal(tracked.status, 1, `the check should fail, it said:\n${tracked.stdout}${tracked.stderr}`)
  assert.match(tracked.stderr, /rename your migration so its timestamp is newer than 20261214000000_profile_and_workspace_images\.sql/i)
  assert.match(tracked.stderr, /20261213000000_too_old\.sql/)

  git(repo, ['checkout', '-q', '-b', 'adds-a-migration'])
  write(repo, '20261213000000_committed_too_old.sql')
  git(repo, ['add', '--', MIGRATIONS])
  git(repo, ['commit', '-qm', 'add an out-of-order migration'])
  const committed = run(repo)
  assert.equal(committed.status, 1, `the check should fail, it said:\n${committed.stdout}${committed.stderr}`)
  assert.match(committed.stderr, /20261213000000_committed_too_old\.sql/)
})

test('the command passes when the added migration is newer, and on existing files only', (t) => {
  const repo = repository(t)
  write(repo, '20261214120000_roles.sql')
  const added = run(repo)
  assert.equal(added.status, 0, `the check should pass, it said:\n${added.stdout}${added.stderr}`)
  assert.match(added.stdout, /Migration order OK/)

  const untouched = repository(t)
  const nothingAdded = run(untouched)
  assert.equal(nothingAdded.status, 0, `existing files must never fail the check:\n${nothingAdded.stdout}${nothingAdded.stderr}`)
  assert.match(nothingAdded.stdout, /Migration order OK/)
})

test('the command says which ref is missing instead of guessing', (t) => {
  const repo = repository(t)
  const missing = spawnSync(process.execPath, [path.join('scripts', 'check-migration-order.mjs'), '--base', 'no-such-branch'], { cwd: repo, encoding: 'utf8' })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /Could not find no-such-branch/)
})

// A small repository with two migrations on branch "main".
function repository(t) {
  const repo = mkdtempSync(path.join(tmpdir(), 'pd-migration-order-'))
  mkdirSync(path.join(repo, ...MIGRATIONS.split('/')), { recursive: true })
  mkdirSync(path.join(repo, 'scripts'), { recursive: true })
  cpSync(script(), path.join(repo, 'scripts', 'check-migration-order.mjs'))
  git(repo, ['init', '-q', '-b', 'main'])
  git(repo, ['config', 'user.email', 'tests@example.com'])
  git(repo, ['config', 'user.name', 'tests'])
  write(repo, '20261018000000_initial_schema.sql')
  write(repo, '20261214000000_profile_and_workspace_images.sql')
  git(repo, ['add', '--', MIGRATIONS])
  git(repo, ['commit', '-qm', 'base migrations'])
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  return repo
}

function write(repo, name) {
  writeFileSync(path.join(repo, ...MIGRATIONS.split('/'), name), '-- harmless\n')
}

function run(repo) {
  return spawnSync(process.execPath, [path.join('scripts', 'check-migration-order.mjs'), '--base', 'main'], { cwd: repo, encoding: 'utf8' })
}

function git(repo, args) {
  return spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
}

function script() {
  return fileURLToPath(new URL('./check-migration-order.mjs', import.meta.url))
}
