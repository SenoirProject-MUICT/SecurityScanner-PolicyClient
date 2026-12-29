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
  assert.deepEqual(on(run({ event: 'pull_request', affected: ['backend', 'database'] })), ['backend', 'database', 'integration', 'label', 'workflows'])
})

test('pull request: a change to only docs/help or docs/help-th runs the help check, not the browser or database tests', () => {
  assert.deepEqual(on(run({ event: 'pull_request', affected: ['help'] })), ['help', 'label', 'workflows'])
  assert.deepEqual(on(run({ event: 'pull_request', affected: ['help-th'] })), ['help', 'label', 'workflows'])
})

test('pull request: e2e runs the parts that are affected, then the report follows', () => {
  const jobs = run({ event: 'pull_request', affected: ['e2e-stack'] })
  assert.deepEqual(on(jobs), ['e2e', 'e2e_stack', 'label', 'publish', 'report', 'workflows'])
  assert.equal(jobs.e2e_mock, false)
})

test('pull request: migration changes run the backend workflow and database checks', () => {
  assert.deepEqual(on(run({ event: 'pull_request', affected: ['database'] })),
    ['backend', 'database', 'integration', 'label', 'workflows'])
})

test('pull request with nothing affected runs only the workflow checks and labelling', () => {
  assert.deepEqual(on(run({ event: 'pull_request' })), ['label', 'workflows'])
})

test('forks and Dependabot: no label job, no publish, tests still run', () => {
  const jobs = run({ event: 'pull_request', affected: ['e2e', 'client'], trusted: false })
  assert.deepEqual(on(jobs), ['client', 'e2e', 'e2e_mock', 'report', 'workflows'])
})

test('visual is not scheduled in ci-rules.yml (paused)', () => {
  assert.equal('visual' in rules.jobs, false)
})

test('ci:full runs every affected-only job on a pull request, but not notify or issue', () => {
  assert.deepEqual(on(run({ event: 'pull_request', labels: ['ci:full'] })),
    ['backend', 'client', 'database', 'e2e', 'e2e_mock', 'e2e_stack', 'help', 'integration', 'label', 'publish', 'report', 'workflows'])
})

test('ci:skip-e2e skips e2e, report and publish only', () => {
  const jobs = run({ event: 'pull_request', affected: ['client', 'e2e', 'e2e-stack'], labels: ['ci:skip-e2e'] })
  assert.deepEqual(on(jobs), ['client', 'label', 'workflows'])
})

test('ci:skip-e2e wins over ci:full', () => {
  const jobs = run({ event: 'pull_request', labels: ['ci:full', 'ci:skip-e2e'] })
  assert.equal(jobs.e2e, false)
  assert.equal(jobs.client, true)
})

test('labels only matter on pull requests', () => {
  assert.equal(run({ event: 'push', labels: ['ci:skip-e2e'] }).client, true)
})

test('push to main: backend checks run, integration tests do not; no E2E, no report', () => {
  const jobs = run({ event: 'push' })
  assert.equal(jobs.backend, true)
  assert.equal(jobs.integration, false)
  assert.deepEqual(on(jobs), ['backend', 'client', 'database', 'help', 'issue', 'notify', 'workflows'])
})

test('pull request with a backend change runs the integration tests after the backend checks', () => {
  assert.equal(run({ event: 'pull_request', affected: ['backend'] }).integration, true)
  assert.equal(run({ event: 'pull_request', affected: ['client'] }).integration, false)
})

test('integration needs backend: a manual choice of e2e does not start it', () => {
  assert.equal(run({ event: 'workflow_dispatch', choice: 'e2e' }).integration, false)
  assert.equal(run({ event: 'workflow_dispatch', choice: 'backend' }).integration, true)
})

test('push to main: client, backend, database, checks, issue and notify; no tests, no report', () => {
  assert.deepEqual(on(run({ event: 'push' })), ['backend', 'client', 'database', 'help', 'issue', 'notify', 'workflows'])
})

test('push to main: packaging runs when a packaging file changed, so main fills the image cache', () => {
  assert.equal(run({ event: 'push', affected: ['packaging'] }).packaging, true)
  assert.equal(run({ event: 'push', affected: ['client'] }).packaging, false)
})

test('schedule: the full pipeline with E2E and the report, no PR-only jobs', () => {
  assert.deepEqual(on(run({ event: 'schedule' })),
    ['backend', 'client', 'database', 'e2e', 'e2e_mock', 'e2e_stack', 'help', 'integration', 'issue', 'notify', 'publish', 'report'])
})

test('manual with all', () => {
  assert.deepEqual(on(run({ event: 'workflow_dispatch', choice: 'all' })),
    ['backend', 'client', 'database', 'e2e', 'e2e_mock', 'e2e_stack', 'help', 'integration', 'notify', 'publish', 'report'])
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
  const scheduled = 'jobs:\n  a:\n    pull_request: no\n    push: modified:a\n    schedule: modified:a\n    manual: no\nnotify:\n  push: always\n  schedule: changes\n  manual: always\n'
  assert.throws(() => parseRules(scheduled), /modified: only works/)
})

test('README table is in step with the rules', () => {
  const readme = `intro\n<!-- rules-table:start (x) -->\nold\n<!-- rules-table:end -->\nend`
  const next = withTable(readme, rules)
  assert.ok(next.includes(renderTable(rules)))
  assert.equal(withTable(next, rules), next)
})

test('only packaging inputs trigger the database comparison, even on full PR runs', () => {
  assert.equal(run({ event: 'pull_request', affected: ['packaging'] }).packaging, true)
  assert.equal(run({ event: 'pull_request', affected: ['client'], labels: ['ci:full'] }).packaging, false)
  assert.equal(run({ event: 'schedule' }).packaging, false)
})
