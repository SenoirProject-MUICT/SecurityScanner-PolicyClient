import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { decide, failureBody } from './failure-issue.mjs'
import { clean, failedTests } from './failures.mjs'
import { buildPayload, jobLines, overall, shouldPost } from './notify-discord.mjs'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const base = { trigger: 'schedule', branch: 'main', sha: 'abcdef1234567', subject: 'feat: x', runUrl: 'https://github.com/o/r/actions/runs/1', startedAt: '2026-12-15T00:00:00Z', now: Date.parse('2026-12-15T00:12:05Z') }
const embed = (payload) => payload.embeds[0]

test('all pass: five green ticks, green embed, nothing mentions anyone', () => {
  const payload = buildPayload({ ...base, needs: fixture('needs-all-pass') })
  assert.equal(embed(payload).title, '✅ Policy Platform: PASSED')
  assert.equal(embed(payload).color, 0x2ecc71)
  assert.equal(embed(payload).description, '✅ Client  ✅ Backend  ✅ Database  ✅ E2E  ⏭️ Visual')
  assert.equal(jobLines(fixture('needs-all-pass')).filter((line) => line.text.startsWith('✅')).length, 4)
  assert.deepEqual(payload.allowed_mentions, { parse: [] })
  assert.equal(embed(payload).fields.find((field) => field.name === 'Duration').value, '12m 5s')
  assert.match(embed(payload).fields.find((field) => field.name === 'Jobs').value, /⏭️ Visual \(paused\)/)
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

test('push to main: skipped jobs stay out of the line except visual', () => {
  const lines = jobLines(fixture('needs-main-push')).map((line) => line.text)
  assert.deepEqual(lines, ['✅ Client', '✅ Backend', '✅ Database', '⏭️ E2E', '⏭️ Visual (paused)', '✅ Workflow checks'])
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

test('issue: open on first failure, comment on later ones, close on a green scheduled run only', () => {
  assert.equal(decide({ failed: true, trigger: 'schedule', hasIssue: false }), 'create')
  assert.equal(decide({ failed: true, trigger: 'push', hasIssue: true }), 'comment')
  assert.equal(decide({ failed: false, trigger: 'schedule', hasIssue: true }), 'close')
  assert.equal(decide({ failed: false, trigger: 'push', hasIssue: true }), 'nothing')
  assert.equal(decide({ failed: false, trigger: 'schedule', hasIssue: false }), 'nothing')
})

test('issue body lists failed jobs and tests with the run link', () => {
  const body = failureBody({ runUrl: 'https://github.com/o/r/actions/runs/1', trigger: 'schedule', sha: 'abcdef1234', jobs: [{ name: 'E2E / mock', conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/1/job/2' }], tests: ['[mock] a › b'] })
  assert.match(body, /open the run/)
  assert.match(body, /job\/2/)
  assert.ok(body.includes('mock\\] a'))
})

test('the number of skipped tests is one extra line when it is known', () => {
  const field = (payload) => embed(payload).fields.find((item) => item.name === 'Skipped tests')
  assert.equal(field(buildPayload({ ...base, needs: fixture('needs-all-pass'), skipped: '7' })).value, '7 skipped in tests/e2e')
  assert.equal(field(buildPayload({ ...base, needs: fixture('needs-all-pass') })), undefined)
})
