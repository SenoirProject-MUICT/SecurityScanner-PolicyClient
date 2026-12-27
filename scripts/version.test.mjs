import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { readVersion } from './version.mjs'

function directory(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'policydesk-version-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function repository(t) {
  const dir = directory(t)
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Version test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgSign=false', ...args,
  ], { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '--quiet')
  git('commit', '--quiet', '--allow-empty', '-m', 'Initial commit')
  return { dir, git }
}

test('shows the highest exact release tag, including annotated tags', (t) => {
  const { dir, git } = repository(t)
  git('tag', 'v1.9.0')
  git('tag', '-a', 'v1.10.0', '-m', 'A release')
  assert.deepEqual(readVersion(dir), { version: '1.10.0', label: 'v1.10.0' })
})

test('shows the commit and highest contained release after a tag', (t) => {
  const { dir, git } = repository(t)
  git('tag', '-a', 'v1.10.0', '-m', 'A release')
  git('update-ref', 'refs/policydesk-update/v1.10.0', 'v1.10.0')
  git('tag', '-d', 'v1.10.0')
  git('tag', 'v1.9.0')
  git('commit', '--quiet', '--allow-empty', '-m', 'Development')
  const commit = git('rev-parse', '--short=7', 'HEAD')
  assert.deepEqual(readVersion(dir), { version: '1.10.0', label: `dev (${commit}) · based on v1.10.0` })
})

test('ignores a downloaded release until its commit is installed', (t) => {
  const { dir, git } = repository(t)
  git('tag', 'v1.0.0')
  git('commit', '--quiet', '--allow-empty', '-m', 'Next release')
  git('tag', '-a', 'v2.0.0', '-m', 'A release')
  git('update-ref', 'refs/policydesk-update/v2.0.0', 'v2.0.0')
  git('checkout', '--quiet', '--detach', 'v1.0.0')
  assert.deepEqual(readVersion(dir), { version: '1.0.0', label: 'v1.0.0' })
  git('tag', '-d', 'v2.0.0')
  git('checkout', '--quiet', '--detach', 'refs/policydesk-update/v2.0.0')
  assert.deepEqual(readVersion(dir), { version: '2.0.0', label: 'v2.0.0' })
})

test('falls back to dev with no release tags or Git checkout', (t) => {
  const { dir, git } = repository(t)
  git('tag', 'test-tag')
  assert.deepEqual(readVersion(dir), { version: '0.0.0', label: 'dev' })
  assert.deepEqual(readVersion(directory(t)), { version: '0.0.0', label: 'dev' })
})

test('uses a supplied build version without Git', (t) => {
  assert.deepEqual(readVersion(directory(t), 'v2.3.4'), { version: '2.3.4', label: 'v2.3.4' })
  assert.deepEqual(readVersion(directory(t), 'v'), { version: '0.0.0', label: 'dev' })
})
