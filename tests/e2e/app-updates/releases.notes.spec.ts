import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '../support/fixtures'
import { root } from '../support/env'

// scripts/release-notes.mjs: the "Database changes" part of a release, which the release workflow
// adds to GitHub's generated notes (docs/releasing.md). No browser or stack is involved.
test.skip(({ mode }) => mode !== 'mock', 'Runs a script; no browser or stack is involved.')

let repo: string
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' })
const run = (...args: string[]) => execFileSync(process.execPath, ['scripts/release-notes.mjs', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const notes = (tag: string) => run(tag)

function commit(message: string, file = 'file') {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
  writeFileSync(path.join(repo, file), `${message}\n`)
  git('add', '-A')
  git('commit', '-qm', message)
}

test.beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'policydesk-notes-'))
  cpSync(path.join(root, 'scripts/release-notes.mjs'), path.join(repo, 'scripts/release-notes.mjs'))
  cpSync(path.join(root, 'scripts/release'), path.join(repo, 'scripts/release'), { recursive: true })
  git('init', '-q', '--initial-branch=main')
  commit('feat: the first thing')
  git('tag', 'v0.1.0')
})
// Guarded, as are the other Node specs' hooks: afterEach also runs for a test skipped by its project.
test.afterEach(() => { if (repo) rmSync(repo, { recursive: true, force: true }) })

test.describe('Release notes database changes', () => {
  test('print nothing when the release adds no migrations @regression', () => {
    expect(notes('v0.1.0')).toBe('')
    commit('chore: tidy up')
    git('tag', 'v0.2.0')
    expect(notes('v0.2.0')).toBe('')
  })

  test('list only the migrations added since the previous release @regression', () => {
    commit('feat(db): add a column', 'apps/backend/supabase/migrations/20990101000000_add.sql')
    git('tag', 'v0.2.0')
    commit('feat(db): add another', 'apps/backend/supabase/migrations/20990102000000_more.sql')
    git('tag', 'v0.3.0')

    const text = notes('v0.3.0')
    expect(text).toMatch(/^## ⚠️ Database changes\n\n/)
    expect(text).toContain('- `20990102000000_more.sql`')
    expect(text).not.toContain('20990101000000_add.sql')
    expect(text).not.toContain('New features')
    expect(text).not.toContain('Breaking changes')
  })

  test('add the Database changes heading to a description only once @regression', () => {
    commit('feat(db): add a column', 'apps/backend/supabase/migrations/20990101000000_add.sql')
    git('tag', 'v0.2.0')
    const file = path.join(repo, 'notes.md')
    writeFileSync(file, 'A short summary for users.\n')

    expect(run('v0.2.0', '--notes', file, '--write').trim()).toBe('changed')
    const saved = readFileSync(file, 'utf8')
    expect(saved).toContain('A short summary for users.')
    expect(saved).toMatch(/## ⚠️ Database changes[\s\S]*`20990101000000_add\.sql`/)

    expect(run('v0.2.0', '--notes', file, '--write').trim()).toBe('unchanged')
    expect(readFileSync(file, 'utf8')).toBe(saved)
  })

  test('keep an existing Database changes heading @regression', () => {
    commit('feat(db): add a column', 'apps/backend/supabase/migrations/20990101000000_add.sql')
    git('tag', 'v0.2.0')
    const file = path.join(repo, 'notes.md')
    writeFileSync(file, 'Summary\n\n## Database changes\n\n- written by hand\n')
    expect(run('v0.2.0', '--notes', file, '--write').trim()).toBe('unchanged')
    expect(readFileSync(file, 'utf8')).toBe('Summary\n\n## Database changes\n\n- written by hand\n')
  })

  test('explain a missing tag @regression', () => {
    expect(() => notes('v9.9.9')).toThrow(/There is no tag v9\.9\.9/)
  })
})
