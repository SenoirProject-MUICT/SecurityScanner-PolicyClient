import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { LEGACY_TITLE, decide, failureBody, formatTimestamp, greenBody, issuesToClose, title } from './failure-issue.mjs'
import { clean, failedTests, hasLegacyJobRun, needsFromJobs } from './failures.mjs'
import { buildPayload, jobLines, notifyEnabled, overall, shouldPost } from './notify-discord.mjs'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const base = { trigger: 'schedule', branch: 'main', sha: 'abcdef1234567', subject: 'feat: x', runUrl: 'https://github.com/o/r/actions/runs/1', startedAt: '2026-12-15T00:00:00Z', now: Date.parse('2026-12-15T00:12:05Z') }
const embed = (payload) => payload.embeds[0]

test('all pass: four green ticks, green embed, nothing mentions anyone', () => {
  const payload = buildPayload({ ...base, needs: fixture('needs-all-pass') })
  assert.equal(embed(payload).title, '✅ Policy Platform: PASSED')
  assert.equal(embed(payload).color, 0x2ecc71)
  assert.equal(embed(payload).description, '✅ Client  ✅ Backend  ✅ Database  ✅ E2E')
  assert.equal(jobLines(fixture('needs-all-pass')).filter((line) => line.text.startsWith('✅')).length, 4)
  assert.deepEqual(payload.allowed_mentions, { parse: [] })
  assert.equal(embed(payload).fields.find((field) => field.name === 'Duration').value, '12m 5s')
  assert.doesNotMatch(embed(payload).fields.find((field) => field.name === 'Jobs').value, /Visual/)
})

test('one failure: red, lists the job with its link and failing tests', () => {
  const jobs = [{ name: 'E2E / stack (1/3)', conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/1/job/9' }, { name: 'Client / x', conclusion: 'success', html_url: 'https://github.com/o/r/actions/runs/1/job/8' }]
  const payload = buildPayload({ ...base, needs: fixture('needs-one-fail'), jobs, tests: ['[stack] login › works'] })
  assert.equal(embed(payload).title, '❌ Policy Platform: FAILED')
  assert.equal(embed(payload).color, 0xe74c3c)
  assert.match(embed(payload).description, /❌ E2E/)
  const failed = embed(payload).fields.find((field) => field.name === 'Failed').value
  assert.match(failed, /^• \[E2E/)
  assert.match(failed, /job\/9/)
  assert.doesNotMatch(failed, /Client/)
  assert.match(failed, /login/)
})

test('cancelled: grey and a warning sign', () => {
  const payload = buildPayload({ ...base, needs: fixture('needs-cancelled') })
  assert.equal(overall(fixture('needs-cancelled')), 'cancelled')
  assert.equal(embed(payload).color, 0x95a5a6)
  assert.match(embed(payload).description, /⚠️ Backend/)
})

test('without NEEDS, an integration-only failure marks Backend and the notification failed', () => {
  const jobs = [
    { name: 'Backend / Checks', conclusion: 'success' },
    { name: 'Backend / Integration', conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/1/job/9' },
  ]
  const needs = needsFromJobs(jobs)
  assert.equal(overall(needs, 'failure'), 'failed')
  const notification = embed(buildPayload({ ...base, needs, jobs, conclusion: 'failure' }))
  assert.equal(notification.title, '❌ Policy Platform: FAILED')
  assert.match(notification.description, /❌ Backend/)
})

test('without NEEDS, a failed integration shard marks Backend failed', () => {
  const needs = needsFromJobs([
    { name: 'Backend / Integration (1)', conclusion: 'success' },
    { name: 'Backend / Integration (2)', conclusion: 'failure' },
  ])
  assert.deepEqual(needs, { backend: { result: 'failure' } })
})

test('push to main: skipped optional jobs stay out of the line', () => {
  const lines = jobLines(fixture('needs-main-push')).map((line) => line.text)
  assert.deepEqual(lines, ['✅ Client', '✅ Backend', '✅ Database', '⏭️ E2E', '✅ Workflow checks'])
})

test('playwright-gate drives E2E status and overall verdict', () => {
  const gateFailed = {
    client: { result: 'success' },
    backend: { result: 'success' },
    database: { result: 'success' },
    e2e: { result: 'success' },
    'playwright-gate': { result: 'failure' },
    result: { result: 'failure' },
  }
  assert.equal(overall(gateFailed), 'failed')
  assert.ok(jobLines(gateFailed).some((line) => line.text === '❌ E2E'))

  const mutedFlakyPassed = {
    client: { result: 'success' },
    backend: { result: 'success' },
    database: { result: 'success' },
    e2e: { result: 'failure' },
    'playwright-gate': { result: 'success' },
    result: { result: 'success' },
  }
  assert.equal(overall(mutedFlakyPassed), 'passed')
  assert.ok(jobLines(mutedFlakyPassed).some((line) => line.text === '✅ E2E'))
})

test('overall preserves report and publish failures/cancellations even when CI result passed', () => {
  const reportFailed = {
    client: { result: 'success' },
    backend: { result: 'success' },
    database: { result: 'success' },
    'playwright-gate': { result: 'success' },
    report: { result: 'failure' },
    publish: { result: 'skipped' },
    result: { result: 'success' },
  }
  assert.equal(overall(reportFailed), 'failed')

  const publishCancelled = {
    client: { result: 'success' },
    backend: { result: 'success' },
    database: { result: 'success' },
    'playwright-gate': { result: 'success' },
    report: { result: 'success' },
    publish: { result: 'cancelled' },
    result: { result: 'success' },
  }
  assert.equal(overall(publishCancelled), 'cancelled')
})

test('hasLegacyJobRun detects completed legacy in-workflow jobs and ignores skipped ones', () => {
  assert.equal(hasLegacyJobRun([{ name: 'Discord message', conclusion: 'success' }], 'Discord message'), true)
  assert.equal(hasLegacyJobRun([{ name: 'Pipeline issue', conclusion: 'failure' }], 'Pipeline issue'), true)
  assert.equal(hasLegacyJobRun([{ name: 'Discord message', conclusion: 'skipped' }], 'Discord message'), false)
  assert.equal(hasLegacyJobRun([{ name: 'CI result', conclusion: 'success' }], 'Discord message'), false)
})

test('buildPayload produces a valid Discord embed when job details are unavailable', () => {
  const payload = buildPayload({ ...base, needs: {}, conclusion: 'failure' })
  const e = embed(payload)
  assert.equal(e.title, '❌ Policy Platform: FAILED')
  assert.equal(e.color, 0xe74c3c)
  assert.ok(!('description' in e) || e.description.length > 0)
  for (const field of e.fields) {
    assert.ok(field.value.trim().length > 0, `field "${field.name}" must not be empty`)
  }
})

test('needsFromJobs maps Policy Platform jobs, ignores raw E2E shards, and prefers worst status', () => {
  const jobs = [
    { name: 'Plan', conclusion: 'success' },
    { name: 'Workflow checks / Checks', conclusion: 'skipped' },
    { name: 'Client / Lint and build', conclusion: 'success' },
    { name: 'Backend / Checks', conclusion: 'neutral' },
    { name: 'Database / Migrations', conclusion: 'timed_out' },
    { name: 'E2E / mock (1/2)', conclusion: 'failure' },
    { name: 'E2E / stack (1/3)', conclusion: 'failure' },
    { name: 'Playwright gate', conclusion: 'success' },
    { name: 'Test report', conclusion: 'success' },
    { name: 'Publish report', conclusion: 'cancelled' },
    { name: 'CI result', conclusion: 'failure' },
    // Duplicate mapped job: failure should beat success
    { name: 'Client / Lint and build', conclusion: 'failure' },
  ]
  const needs = needsFromJobs(jobs)
  assert.deepEqual(needs, {
    plan: { result: 'success' },
    workflows: { result: 'skipped' },
    client: { result: 'failure' },
    backend: { result: 'skipped' },
    database: { result: 'failure' },
    'playwright-gate': { result: 'success' },
    report: { result: 'success' },
    publish: { result: 'cancelled' },
  })
  assert.equal('e2e' in needs, false)
  assert.equal('result' in needs, false)
})

test('cancelled run with always() CI result failure stays cancelled', () => {
  const jobs = [
    { name: 'Plan', conclusion: 'success' },
    { name: 'Client / Lint and build', conclusion: 'cancelled' },
    { name: 'Backend / Checks', conclusion: 'cancelled' },
    { name: 'CI result', conclusion: 'failure' },
  ]
  assert.equal(overall(needsFromJobs(jobs)), 'cancelled')
  assert.equal(overall({ plan: { result: 'success' }, client: { result: 'cancelled' }, result: { result: 'failure' } }), 'cancelled')
})

test('run cancelled during E2E shards or unmapped jobs stays cancelled and does not close issues or post recovery', () => {
  const e2eCancelledJobs = [
    { name: 'Plan', conclusion: 'success' },
    { name: 'Client / Lint and build', conclusion: 'success' },
    { name: 'E2E / mock (1/2)', conclusion: 'cancelled' },
    { name: 'Playwright gate', conclusion: 'skipped' },
    { name: 'CI result', conclusion: 'failure' },
  ]
  const e2eNeeds = needsFromJobs(e2eCancelledJobs)
  const e2eStatus = overall(e2eNeeds, 'cancelled')
  assert.equal(e2eStatus, 'cancelled')
  assert.equal(overall(e2eNeeds), 'cancelled')
  assert.deepEqual(
    issuesToClose({
      openIssues: [{ number: 124, title: 'Pipeline failing: Policy Platform' }, { number: 130, title: 'Scheduled pipeline failing: Policy Platform' }],
      workflow: 'Policy Platform',
      trigger: 'schedule',
      failed: e2eStatus === 'failed',
      cancelled: e2eStatus === 'cancelled',
    }),
    [],
  )
  assert.equal(shouldPost({ mode: 'changes', status: e2eStatus, previous: 'failure' }), false)

  // Unmapped job cancelled while all mapped jobs succeeded/skipped: conclusion 'cancelled' must still win over 'passed'
  const unmappedCancelledNeeds = needsFromJobs([
    { name: 'Plan', conclusion: 'success' },
    { name: 'Client / Lint and build', conclusion: 'success' },
    { name: 'Playwright gate', conclusion: 'skipped' },
  ])
  assert.equal(overall(unmappedCancelledNeeds, 'cancelled'), 'cancelled')
})

test('recovery after a failed scheduled run says back to green', () => {
  const payload = buildPayload({ ...base, needs: fixture('needs-all-pass'), previous: 'failure' })
  assert.match(embed(payload).title, /back to green/)
})

test('when to post', () => {
  assert.equal(shouldPost({ mode: 'always', status: 'passed', previous: '' }), true)
  assert.equal(shouldPost({ mode: 'changes', status: 'passed', previous: 'success' }), false)
  assert.equal(shouldPost({ mode: 'changes', status: 'passed', previous: 'failure' }), true)
  assert.equal(shouldPost({ mode: 'changes', status: 'failed', previous: 'failure' }), true)
  assert.equal(shouldPost({ mode: 'changes', status: 'cancelled', previous: 'failure' }), false)
  assert.equal(shouldPost({ mode: 'never', status: 'failed', previous: '' }), false)
})

test('notifyEnabled honors jobs.notify trigger rule and preserves Plan-failure fallback', () => {
  const rules = {
    jobs: { notify: { pull_request: 'no', push: 'no', schedule: 'yes', manual: 'yes' } },
    notify: { push: 'always', schedule: 'changes', manual: 'always' },
  }
  const okPlan = { plan: { result: 'success' } }
  const failedPlan = { plan: { result: 'failure' } }

  assert.equal(notifyEnabled({ rules, trigger: 'push', needs: okPlan }), false)
  assert.equal(notifyEnabled({ rules, trigger: 'push', needs: failedPlan }), true)
  assert.equal(notifyEnabled({ rules, trigger: 'pull_request', needs: failedPlan }), false)
  assert.equal(notifyEnabled({ rules, trigger: 'schedule', needs: okPlan }), true)
  assert.equal(notifyEnabled({ rules, trigger: 'workflow_dispatch', needs: okPlan }), true)
})

test('untrusted text is neutralised and cut to Discord limits', () => {
  const evil = '@everyone <@123> [click](https://evil.example) `x` ' + 'a'.repeat(5000)
  const payload = buildPayload({ ...base, branch: evil, subject: evil, needs: fixture('needs-one-fail'), tests: Array(50).fill(evil), jobs: [{ name: evil, conclusion: 'failure', html_url: 'https://evil.example/x' }] })
  const text = JSON.stringify(payload)
  assert.doesNotMatch(text, /@everyone|<@123>|\]\(https:\/\/evil/)
  for (const field of embed(payload).fields) assert.ok(field.value.length <= 1024, field.name)
  assert.ok(embed(payload).description.length <= 4096)
  assert.doesNotMatch(embed(payload).fields.find((field) => field.name === 'Failed').value, /evil\.example\/x/)
})

test('clean removes controls and mentions', () => {
  assert.equal(clean('a\n‮b@c'), 'a b@​c')
})

test('failed tests are read from the Playwright report', () => {
  const results = { suites: [{ title: 'f.spec.ts', specs: [], suites: [{ title: 'login', specs: [{ title: 'works', tests: [{ projectName: 'stack', status: 'unexpected' }, { projectName: 'mock', status: 'expected' }] }] }] }] }
  assert.deepEqual(failedTests(results), ['[stack] login › works'])
})

test('issue titles distinguish scheduled runs from push runs', () => {
  assert.equal(title('Policy Platform', 'schedule'), 'Scheduled pipeline failing: Policy Platform')
  assert.equal(title('Policy Platform', 'push'), 'Pipeline failing: Policy Platform')
  assert.equal(LEGACY_TITLE('Policy Platform'), 'Pipeline failing: Policy Platform')
})

test('formatTimestamp formats Bangkok (+07) and UTC ISO timestamps', () => {
  assert.equal(formatTimestamp('2026-12-19T06:05:12.456Z'), '2026-12-19 13:05:12 +07 (Asia/Bangkok) · 2026-12-19T06:05:12Z')
})

test('issue: open on first failure, comment on later ones, close on a green scheduled run only', () => {
  assert.equal(decide({ failed: true, trigger: 'schedule', hasIssue: false }), 'create')
  assert.equal(decide({ failed: true, trigger: 'push', hasIssue: true }), 'comment')
  assert.equal(decide({ failed: false, trigger: 'schedule', hasIssue: true }), 'close')
  assert.equal(decide({ failed: false, trigger: 'push', hasIssue: true }), 'nothing')
  assert.equal(decide({ failed: false, trigger: 'schedule', hasIssue: false }), 'nothing')
})

test('issue body for schedule shows Scheduled pipeline failure and Bangkok/UTC timestamp', () => {
  const body = failureBody({
    runUrl: 'https://github.com/o/r/actions/runs/1',
    trigger: 'schedule',
    sha: 'abcdef1234',
    failedAt: '2026-12-19T06:05:12Z',
    jobs: [{ name: 'E2E / mock', conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/1/job/2' }],
    tests: ['[mock] a › b'],
  })
  assert.match(body, /^\*\*Scheduled pipeline failure\*\*/)
  assert.match(body, /\*\*When:\*\* 2026-12-19 13:05:12 \+07 \(Asia\/Bangkok\) · 2026-12-19T06:05:12Z/)
  assert.match(body, /open the run/)
  assert.match(body, /job\/2/)
  assert.ok(body.includes('mock\\] a'))
})

test('issue body for push shows Main pipeline failure and timestamp', () => {
  const body = failureBody({
    runUrl: 'https://github.com/o/r/actions/runs/2',
    trigger: 'push',
    sha: '1234567890',
    startedAt: '2026-12-19T06:05:12Z',
    jobs: [],
    tests: [],
  })
  assert.match(body, /^\*\*Main pipeline failure\*\*/)
  assert.match(body, /\*\*When:\*\* 2026-12-19 13:05:12 \+07 \(Asia\/Bangkok\) · 2026-12-19T06:05:12Z/)
})

test('greenBody includes Bangkok and UTC timestamp and run link', () => {
  const body = greenBody('https://github.com/o/r/actions/runs/3', '2026-12-19T06:05:12Z')
  assert.match(body, /2026-12-19 13:05:12 \+07 \(Asia\/Bangkok\) · 2026-12-19T06:05:12Z/)
  assert.match(body, /open the run/)
})

test('issuesToClose closes both new scheduled and legacy Pipeline failing issues on green schedule run', () => {
  const openIssues = [
    { number: 124, title: 'Pipeline failing: Policy Platform' },
    { number: 130, title: 'Scheduled pipeline failing: Policy Platform' },
    { number: 99, title: 'Unrelated issue' },
  ]
  assert.deepEqual(
    issuesToClose({ openIssues, workflow: 'Policy Platform', trigger: 'schedule', failed: false, cancelled: false }).map((i) => i.number),
    [124, 130],
  )
  // Even when only legacy issue #124 is open, a green scheduled run closes it
  assert.deepEqual(
    issuesToClose({ openIssues: [openIssues[0]], workflow: 'Policy Platform', trigger: 'schedule', failed: false, cancelled: false }).map((i) => i.number),
    [124],
  )
  // Never closes on push, failure, or cancellation
  assert.deepEqual(issuesToClose({ openIssues, workflow: 'Policy Platform', trigger: 'push', failed: false, cancelled: false }), [])
  assert.deepEqual(issuesToClose({ openIssues, workflow: 'Policy Platform', trigger: 'schedule', failed: true, cancelled: false }), [])
  assert.deepEqual(issuesToClose({ openIssues, workflow: 'Policy Platform', trigger: 'schedule', failed: false, cancelled: true }), [])
})
