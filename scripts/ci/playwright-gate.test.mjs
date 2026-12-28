import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { SHARDS } from './e2e-shards.mjs'
import { collectFailures, matchFailures } from './playwright-gate.mjs'

const passing = { title: 'opens settings', qualified: '[mock] settings.spec.ts › opens settings', outcome: 'expected' }
const failure = { ...passing, outcome: 'unexpected' }
const other = { title: 'loads dashboard', qualified: '[mock] dashboard.spec.ts › loads dashboard', outcome: 'unexpected' }
const report = (...tests) => ({ status: tests.some(t => t.outcome === 'unexpected') ? 'failed' : 'passed', errors: 0, tests })
const issue = (title, number = 1) => ({ title, number })

test('uses final outcomes and retains explicit skips', () => {
  assert.deepEqual(collectFailures([report(passing, { ...other, outcome: 'flaky' },
    { ...other, qualified: '[mock-mobile] dashboard.spec.ts › loads dashboard', outcome: 'skipped' })]), [])
})

test('mixed tracked and untracked failures block the gate', () => {
  const reports = [report(failure), report(other)]
  assert.deepEqual(matchFailures(reports, [issue(failure.qualified)]).map(result => result.issue?.number), [1, undefined])
})

test('qualified issue matching is stable across enabled suites', () => {
  const mock = report(failure)
  const stack = report({ ...passing, qualified: '[stack] settings.spec.ts › opens settings', outcome: 'skipped' })
  for (const reports of [[mock], [mock, stack]]) {
    assert.equal(matchFailures(reports, [issue(failure.title)])[0].issue, undefined)
    assert.equal(matchFailures(reports, [issue(failure.qualified)])[0].issue.number, 1)
    assert.equal(matchFailures(reports, [issue(failure.qualified.toUpperCase())])[0].issue, undefined)
  }
})

test('duplicate qualified titles are ambiguous even when the other test passes', () => {
  assert.equal(matchFailures([report(failure, passing)], [issue(failure.qualified)])[0].issue, undefined)
})

test('multiple eligible issues are ambiguous', () => {
  assert.equal(matchFailures([report(failure)], [issue(failure.qualified), issue(failure.qualified, 2)])[0].issue, undefined)
})

test('incomplete and infrastructure reports block before issue lookup', () => {
  for (const invalid of [null, report(), report({ ...passing, outcome: 'incomplete' }),
    { ...report(failure), errors: 1 }, { ...report(failure), status: 'interrupted' },
    report({ ...failure, infrastructure: true }), { ...report(passing), status: 'failed' }]) {
    assert.throws(() => collectFailures([invalid]), /Incomplete or infrastructure/)
  }
})

test('the CLI requires every enabled mock shard and a successful lookup when needed', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'playwright-gate-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = { ...process.env, E2E_MOCK: 'true', E2E_STACK: 'false', GITHUB_REPOSITORY: 'owner/repo' }
  const script = fileURLToPath(new URL('./playwright-gate.mjs', import.meta.url))
  const run = () => spawnSync(process.execPath, [script], { cwd, env, encoding: 'utf8' })
  const writeShard = (index, results, code) => {
    const dir = join(cwd, 'gate-reports', `playwright-gate-mock-${index}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'results.json'), JSON.stringify(results))
    writeFileSync(join(dir, 'exit-code'), String(code))
  }

  writeShard(0, report(failure), 1)
  assert.match(run().stderr, /shard mock-1/)
  writeShard(1, report({ ...other, outcome: 'expected' }), 0)
  assert.match(run().stderr, /shard mock-2/)
  for (let index = 2; index < SHARDS.mock; index++) {
    writeShard(index, report({ ...passing, qualified: `[mock] shard-${index}.spec.ts › passes` }), 0)
  }
  assert.equal(run().status, 1)
  writeFileSync(join(cwd, 'flaky-issues.json'), JSON.stringify([[issue(failure.qualified)]]))
  const accepted = run()
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.match(accepted.stdout, /https:\/\/github.com\/owner\/repo\/issues\/1/)
  writeShard(1, report(other), 1)
  assert.equal(run().status, 1)
})
