import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { MIGRATIONS_DIR } from './release/migrations.mjs'

const cli = fileURLToPath(new URL('./release-notes.mjs', import.meta.url))

function repository(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'zentra-release-notes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=Notes test', '-c', 'user.email=test@example.com',
      '-c', 'commit.gpgsign=false', '-c', 'tag.gpgSign=false', ...args], { cwd: dir, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(result.stderr)
    return result.stdout.trim()
  }
  mkdirSync(path.join(dir, MIGRATIONS_DIR), { recursive: true })
  git('init', '--quiet', '-b', 'main')
  const write = (name, text = name) => writeFileSync(path.join(dir, MIGRATIONS_DIR, name), text)
  const commit = (message, ...tags) => {
    git('add', '-A')
    git('commit', '--quiet', '--allow-empty', '-m', message)
    for (const tag of tags) git('tag', tag)
  }
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' })
  return { dir, write, commit, run }
}

test('the notes command prints the database changes added since the previous release', (t) => {
  const { write, commit, run } = repository(t)
  write('20260101000000_first.sql')
  commit('first', 'v1.0.0')
  write('20260102000000_second.sql')
  commit('second', 'v1.1.0')

  const result = run('v1.1.0')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^## ⚠️ Database changes\n\n/)
  assert.match(result.stdout, /- `20260102000000_second\.sql`/)
  assert.doesNotMatch(result.stdout, /20260101000000_first/)

  const first = run('v1.0.0')
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /- `20260101000000_first\.sql`/)
})

test('the notes command ensures a Database changes heading in a notes file only once', (t) => {
  const { dir, write, commit, run } = repository(t)
  write('20260101000000_first.sql')
  commit('first', 'v1.0.0')
  write('20260102000000_second.sql')
  commit('second', 'v1.1.0')
  const notes = path.join(dir, 'notes.md')
  writeFileSync(notes, 'A short summary for users.\n')

  const changed = run('v1.1.0', '--previous', 'v1.0.0', '--notes', notes, '--write')
  assert.equal(changed.status, 0, changed.stderr)
  assert.equal(changed.stdout.trim(), 'changed')
  const content = readFileSync(notes, 'utf8')
  assert.ok(content.startsWith('A short summary for users.'))
  assert.match(content, /## ⚠️ Database changes/)
  assert.match(content, /- `20260102000000_second\.sql`/)

  const again = run('v1.1.0', '--previous', 'v1.0.0', '--notes', notes, '--write')
  assert.equal(again.status, 0, again.stderr)
  assert.equal(again.stdout.trim(), 'unchanged')
  assert.equal(readFileSync(notes, 'utf8'), content)

  const explicitHeading = path.join(dir, 'explicit.md')
  writeFileSync(explicitHeading, 'Summary\n\n## Database changes\n\n- mine\n')
  const kept = run('v1.1.0', '--previous', 'v1.0.0', '--notes', explicitHeading, '--write')
  assert.equal(kept.stdout.trim(), 'unchanged')
  assert.equal(readFileSync(explicitHeading, 'utf8'), 'Summary\n\n## Database changes\n\n- mine\n')
})

test('the notes command adds nothing when no migrations were added', (t) => {
  const { dir, write, commit, run } = repository(t)
  write('20260101000000_first.sql')
  commit('first', 'v1.0.0')
  commit('no migrations', 'v1.0.1')
  const plain = run('v1.0.1')
  assert.equal(plain.status, 0, plain.stderr)
  assert.equal(plain.stdout, '')
  const notes = path.join(dir, 'notes.md')
  writeFileSync(notes, 'Summary\n')
  const kept = run('v1.0.1', '--notes', notes, '--write')
  assert.equal(kept.status, 0, kept.stderr)
  assert.equal(kept.stdout.trim(), 'unchanged')
  assert.equal(readFileSync(notes, 'utf8'), 'Summary\n')
})

test('the notes command refuses a bad or unknown tag', (t) => {
  const { run } = repository(t)
  const bad = run('1.0.0')
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /vX\.Y\.Z/)
  const unknown = run('v9.9.9')
  assert.equal(unknown.status, 1)
  assert.match(unknown.stderr, /no tag v9\.9\.9/i)
})
