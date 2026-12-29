import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { diffMigrations, MIGRATIONS_DIR } from './migrations.mjs'

const cli = fileURLToPath(new URL('./migrations.mjs', import.meta.url))
const migration = (name) => `${MIGRATIONS_DIR}/${name}`

function repository(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-migrations-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=Migrations test', '-c', 'user.email=test@example.com',
      '-c', 'commit.gpgsign=false', '-c', 'tag.gpgSign=false', ...args], { cwd: dir, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(result.stderr)
    return result.stdout.trim()
  }
  mkdirSync(path.join(dir, MIGRATIONS_DIR), { recursive: true })
  git('init', '--quiet', '-b', 'main')
  const write = (name, text = name) => writeFileSync(path.join(dir, migration(name)), text)
  const commit = (message, ...tag) => {
    git('add', '-A')
    git('commit', '--quiet', '-m', message)
    for (const name of tag) git('tag', name)
  }
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' })
  return { dir, git, write, commit, run }
}

test('diffMigrations lists added, edited and deleted files sorted', () => {
  const before = { '20260101000000_a.sql': 'a1', '20260102000000_b.sql': 'b1', '20260103000000_c.sql': 'c1' }
  const after = { '20260101000000_a.sql': 'a1', '20260102000000_b.sql': 'b2', '20260104000000_d.sql': 'd1' }
  assert.deepEqual(diffMigrations(before, after), {
    added: ['20260104000000_d.sql'],
    edited: ['20260102000000_b.sql'],
    deleted: ['20260103000000_c.sql'],
  })
  assert.deepEqual(diffMigrations({}, before).added, Object.keys(before).sort())
  assert.deepEqual(diffMigrations(before, before), { added: [], edited: [], deleted: [] })
})

test('the command reports additions and allows none as the previous ref', (t) => {
  const { write, commit, run } = repository(t)
  write('20260101000000_first.sql')
  commit('first', 'v1.0.0')
  write('20260102000000_second.sql')
  commit('second', 'v1.1.0')

  const added = run('--previous', 'v1.0.0', '--current', 'HEAD')
  assert.equal(added.status, 0, added.stderr)
  assert.deepEqual(JSON.parse(added.stdout), { added: ['20260102000000_second.sql'], edited: [], deleted: [] })

  const first = run('--previous', 'none', '--current', 'HEAD')
  assert.equal(first.status, 0, first.stderr)
  assert.deepEqual(JSON.parse(first.stdout).added, ['20260101000000_first.sql', '20260102000000_second.sql'])
})

test('the command refuses an edited or deleted used migration', (t) => {
  const { dir, write, commit, run } = repository(t)
  write('20260101000000_first.sql', 'first')
  commit('first', 'v1.0.0')

  const edited = repository(t)
  edited.write('20260101000000_first.sql', 'first')
  edited.commit('first', 'v1.0.0')
  edited.write('20260101000000_first.sql', 'changed')
  edited.commit('edit used migration')
  const editResult = edited.run('--previous', 'v1.0.0', '--current', 'HEAD')
  assert.equal(editResult.status, 1)
  assert.match(editResult.stderr, /edited or deleted/i)
  assert.match(editResult.stderr, /20260101000000_first\.sql/)

  const deleted = repository(t)
  deleted.write('20260101000000_first.sql', 'first')
  deleted.commit('first', 'v1.0.0')
  rmSync(path.join(deleted.dir, migration('20260101000000_first.sql')))
  deleted.commit('delete used migration')
  const deleteResult = deleted.run('--previous', 'v1.0.0', '--current', 'HEAD')
  assert.equal(deleteResult.status, 1)
  assert.match(deleteResult.stderr, /edited or deleted/i)
  assert.match(deleteResult.stderr, /20260101000000_first\.sql/)

  // The helper repository above also proves a fresh repository needs no edits.
  assert.equal(run('--previous', 'none', '--current', 'HEAD').status, 0)
  assert.ok(dir)
})

test('the command writes its JSON report to an output file', (t) => {
  const { dir, write, commit, run } = repository(t)
  write('20260101000000_first.sql')
  commit('first', 'v1.0.0')
  const out = path.join(dir, 'migrations.json')
  const result = run('--previous', 'none', '--current', 'HEAD', '--output', out)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).added, ['20260101000000_first.sql'])
})
