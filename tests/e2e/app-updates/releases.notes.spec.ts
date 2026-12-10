import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '../support/fixtures'
import { root } from '../support/env'

// scripts/release-notes.mjs, which the release workflow uses to write each description.
test.skip(({ mode }) => mode !== 'mock', 'Runs a script; no browser or stack is involved.')

let repo: string
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' })
const notes = (tag: string) => execFileSync(process.execPath, ['scripts/release-notes.mjs', tag], { cwd: repo, encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: 'example/fork' }, stdio: ['ignore', 'pipe', 'pipe'] })

function commit(message: string, file = 'file') {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
  writeFileSync(path.join(repo, file), `${message}\n`)
  git('add', '-A')
  git('commit', '-qm', message)
}

test.beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'policydesk-notes-'))
  cpSync(path.join(root, 'scripts/release-notes.mjs'), path.join(repo, 'scripts/release-notes.mjs'))
  git('init', '-q', '--initial-branch=main')
  commit('feat: the first thing')
  git('tag', 'v0.1.0')
})
// Guarded, as are the other Node specs' hooks: afterEach also runs for a test skipped by its project.
test.afterEach(() => { if (repo) rmSync(repo, { recursive: true, force: true }) })

test.describe('Release descriptions', () => {
  test('say so for the first release @regression', () => {
    expect(notes('v0.1.0')).toContain('The first release.')
  })

  test('group changes and call out migrations and breaking changes @regression', () => {
    commit('feat(db): add a column', 'apps/backend/supabase/migrations/20990101000000_add.sql')
    commit('fix: a bug')
    commit('feat!: remove the old export')
    commit('chore: tidy up')
    git('tag', 'v0.2.0')
    const text = notes('v0.2.0')
    expect(text).toMatch(/## ⚠️ Breaking changes\n\n- remove the old export/)
    expect(text).toMatch(/## ⚠️ Database changes[\s\S]*`20990101000000_add\.sql`/)
    expect(text).toMatch(/## New features\n\n- \*\*db:\*\* add a column/)
    expect(text).toMatch(/## Fixes\n\n- a bug/)
    expect(text).toMatch(/## Other changes\n\n- tidy up/)
    expect(text).toContain('https://github.com/example/fork/compare/v0.1.0...v0.2.0')
  })

  test('explain a missing tag @regression', () => {
    expect(() => notes('v9.9.9')).toThrow(/There is no tag v9\.9\.9/)
  })
})
