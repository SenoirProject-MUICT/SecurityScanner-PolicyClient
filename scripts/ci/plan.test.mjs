import assert from 'node:assert/strict'
import { test } from 'node:test'
import { plan } from './plan.mjs'
import { loadRules, parseRules } from './rules.mjs'
import { renderTable, withTable } from './rules-table.mjs'

const rules = loadRules()
const run = (input) => plan({ rules, ...input }).jobs
const on = (jobs) => Object.keys(jobs).filter((name) => jobs[name]).sort()

test('pull request: only what is affected', () => {
  assert.deepEqual(on(run({ event: 'pull_request', affected: ['client'] })), ['client', 'label', 'workflows'])
  assert.deepEqual(on(run({ event: 'pull_request', affected: ['backend', 'database'] })), ['backend', 'database', 'label', 'workflows'])
})

test('pull request: e2e runs the parts that are affected, then the report follows', () => {
  const jobs = run({ event: 'pull_request', affected: ['e2e-stack'] })
  assert.deepEqual(on(jobs), ['e2e', 'e2e_stack', 'label', 'publish', 'report', 'skips', 'workflows'])
  assert.equal(jobs.e2e_mock, false)
})

test('pull request with nothing affected runs only the workflow checks and labelling', () => {
  assert.deepEqual(on(run({ event: 'pull_request' })), ['label', 'workflows'])
})

test('forks and Dependabot: no label job, no publish, tests still run', () => {
  const jobs = run({ event: 'pull_request', affected: ['e2e', 'client'], trusted: false })
  assert.deepEqual(on(jobs), ['client', 'e2e', 'e2e_mock', 'report', 'skips', 'workflows'])
})

test('the skip check runs when E2E files change and on pushes, not for other changes', () => {
  assert.equal(run({ event: 'pull_request', affected: ['e2e'] }).skips, true)
  assert.equal(run({ event: 'pull_request', affected: ['client'] }).skips, false)
  assert.equal(run({ event: 'push' }).skips, true)
})

test('visual is skipped on every trigger, even with ci:full', () => {
  for (const event of ['pull_request', 'push', 'schedule', 'workflow_dispatch']) {
    assert.equal(run({ event, affected: ['visual'], labels: ['ci:full'] }).visual, false, event)
  }
})

test('ci:full runs every affected-only job on a pull request, but not notify or issue', () => {
  assert.deepEqual(on(run({ event: 'pull_request', labels: ['ci:full'] })),
    ['backend', 'client', 'database', 'e2e', 'e2e_mock', 'e2e_stack', 'label', 'publish', 'report', 'skips', 'workflows'])
})

test('ci:skip-e2e skips e2e, report and publish only', () => {
  const jobs = run({ event: 'pull_request', affected: ['client', 'e2e', 'e2e-stack'], labels: ['ci:skip-e2e'] })
  assert.deepEqual(on(jobs), ['client', 'label', 'skips', 'workflows'])
})

test('ci:skip-e2e wins over ci:full', () => {
  const jobs = run({ event: 'pull_request', labels: ['ci:full', 'ci:skip-e2e'] })
  assert.equal(jobs.e2e, false)
  assert.equal(jobs.client, true)
})

test('labels only matter on pull requests', () => {
  assert.equal(run({ event: 'push', labels: ['ci:skip-e2e'] }).client, true)
})

test('push to main: client, backend, database, checks, issue and notify; no tests, no report', () => {
  assert.deepEqual(on(run({ event: 'push' })), ['backend', 'client', 'database', 'issue', 'notify', 'skips', 'workflows'])
})

test('schedule: the full pipeline with E2E and the report, no PR-only jobs', () => {
  assert.deepEqual(on(run({ event: 'schedule' })),
    ['backend', 'client', 'database', 'e2e', 'e2e_mock', 'e2e_stack', 'issue', 'notify', 'publish', 'report'])
})

test('manual with all', () => {
  assert.deepEqual(on(run({ event: 'workflow_dispatch', choice: 'all' })),
    ['backend', 'client', 'database', 'e2e', 'e2e_mock', 'e2e_stack', 'notify', 'publish', 'report'])
})

test('manual choices', () => {
  assert.deepEqual(on(run({ event: 'workflow_dispatch', choice: 'client' })), ['client', 'notify'])
  assert.deepEqual(on(run({ event: 'workflow_dispatch', choice: 'e2e-mock' })), ['e2e', 'e2e_mock', 'notify', 'publish', 'report'])
  assert.deepEqual(on(run({ event: 'workflow_dispatch', choice: 'e2e' })), ['e2e', 'e2e_mock', 'e2e_stack', 'notify', 'publish', 'report'])
})

test('notify settings come from the table', () => {
  assert.equal(plan({ rules, event: 'schedule' }).notify, 'changes')
  assert.equal(plan({ rules, event: 'push' }).notify, 'always')
})

test('unknown events are refused', () => {
  assert.throws(() => plan({ rules, event: 'merge_group' }), /Unsupported event/)
})

test('rules parser rejects bad values', () => {
  const bad = 'jobs:\n  a:\n    pull_request: maybe\n    push: no\n    schedule: no\n    manual: no\nnotify:\n  push: always\n  schedule: changes\n  manual: always\n'
  assert.throws(() => parseRules(bad), /pull_request must be/)
})

test('README table is in step with the rules', () => {
  const readme = `intro\n<!-- rules-table:start (x) -->\nold\n<!-- rules-table:end -->\nend`
  const next = withTable(readme, rules)
  assert.ok(next.includes(renderTable(rules)))
  assert.equal(withTable(next, rules), next)
})
