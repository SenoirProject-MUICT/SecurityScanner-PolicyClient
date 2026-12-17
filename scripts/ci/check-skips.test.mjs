// Tests for scripts/ci/check-skips.mjs. Run with: node --test scripts/ci/check-skips.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findSkips } from './check-skips.mjs'

const script = fileURLToPath(new URL('./check-skips.mjs', import.meta.url))
const scan = (source) => findSkips(source, 'a.spec.ts')

test('a skip with an issue number in its reason passes and is counted', () => {
  const found = scan(`test.skip(true, 'flaky #12: animation timing')\ntest.fixme(true, 'see #7')`)
  assert.deepEqual(found.map((skip) => skip.ok), [true, true])
})

test('skipFlaky is counted and needs a #number', () => {
  const found = scan(`skipFlaky(test, '#41', 'x')\nskipFlaky(test, 'soon', 'x')`)
  assert.deepEqual(found.map((skip) => skip.ok), [true, false])
})

test('an unconditional skip without a number fails: no arguments, a title with a body, true, describe', () => {
  const found = scan([
    `test.skip()`,
    `test.fixme('title', async () => {})`,
    `test.skip(true, 'no number here')`,
    `test.describe.skip('group', () => {})`,
    `test.describe.fixme('group', () => {}) // #3 is in a comment, not in the call`,
  ].join('\n'))
  assert.equal(found.length, 5)
  assert.ok(found.every((skip) => !skip.ok))
  assert.deepEqual(found.map((skip) => skip.line), [1, 2, 3, 4, 5])
})

test('a skip with a condition is a setup guard, not a skipped test', () => {
  const found = scan([
    `test.skip(({ mode }) => mode !== 'mock', 'Runs on the mock client.')`,
    `test.skip(process.platform === 'win32', 'The stand-in is a shell script.')`,
    `test.skip(width === 'phone', 'Skipped: nested (calls), ok')`,
  ].join('\n'))
  assert.deepEqual(found, [])
})

test('commas and parentheses inside the reason do not confuse the reader', () => {
  assert.equal(scan(`test.skip(true, 'flaky #9: fails (sometimes), not always')`)[0].ok, true)
})

test('the command line fails on a skip without a number and prints its place; --count prints the number', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'check-skips-'))
  try {
    mkdirSync(path.join(dir, 'tests/e2e/area'), { recursive: true })
    writeFileSync(path.join(dir, 'tests/e2e/area/a.spec.ts'), `test('x', () => {\n  test.skip()\n})\n`)
    const run = (...args) => spawnSync(process.execPath, [script, '--root', dir, ...args], { encoding: 'utf8' })
    const failed = run()
    assert.equal(failed.status, 1)
    assert.match(failed.stderr + failed.stdout, /tests\/e2e\/area\/a\.spec\.ts:2/)
    assert.equal(run('--count').stdout.trim(), '1')
    writeFileSync(path.join(dir, 'tests/e2e/area/a.spec.ts'), `test('x', () => {\n  skipFlaky(test, '#5', 'x')\n})\n`)
    assert.equal(run().status, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
