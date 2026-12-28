import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CLIENT_TEST_GLOB, EXTRA_TESTS, testFiles } from './test-unit.mjs'

const script = fileURLToPath(new URL('./test-unit.mjs', import.meta.url))
const root = fileURLToPath(new URL('..', import.meta.url))

test('finds every client test file under apps/client/src by itself', () => {
  const expected = readdirSync(path.join(root, 'apps/client/src'), { recursive: true })
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => `apps/client/src/${name.split(path.sep).join('/')}`)
    .sort()
  assert.ok(expected.length >= 13, 'expected the client test files to exist')
  assert.deepEqual(testFiles().filter((file) => !EXTRA_TESTS.includes(file)), expected)
})

test('includes the version-diff test that lives in scripts', () => {
  assert.equal(CLIENT_TEST_GLOB, 'apps/client/src/**/*.test.mjs')
  assert.deepEqual(EXTRA_TESTS, ['scripts/version-diff.test.mjs'])
  assert.equal(testFiles().includes('scripts/version-diff.test.mjs'), true)
})

test('fails when no client test file matches the pattern', () => {
  assert.throws(() => testFiles({ glob: () => [] }), /No unit test files found/)
})

test('the command exits non-zero with a message when no client test file is found', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'unit-tests-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /No unit test files found/)
})
