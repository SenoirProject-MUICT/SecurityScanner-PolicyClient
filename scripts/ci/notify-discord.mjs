// Posts the pipeline result to Discord through a channel webhook. No dependencies, never throws
// out of the CLI (a failed message must not fail the pipeline) and never prints the webhook URL.
//
//   node scripts/ci/notify-discord.mjs --dry-run     print the message instead of sending it
//
// Environment: NEEDS (JSON of the workflow's "needs"), TRIGGER (push | schedule | workflow_dispatch),
// NOTIFY_MODE (always | changes | never, from ci-rules.yml), BRANCH, SHA, COMMIT_SUBJECT, REPO, RUN_ID,
// RUN_ATTEMPT, DISCORD_WEBHOOK_URL (secret), GH_TOKEN, REPORT_JSON (optional path), SKIPPED_TESTS (optional count).
// Dry run needs no network: set RUN_STARTED_AT, PREVIOUS (success | failure) and optionally JOBS_JSON (a file) yourself.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { clean, failedJobs, fetchJobs, githubUrl, previousScheduled, readTests, runStartedAt } from './failures.mjs'

const EMOJI = { success: '✅', failure: '❌', cancelled: '⚠️', skipped: '⏭️' }
const COLOR = { passed: 0x2ecc71, failed: 0xe74c3c, cancelled: 0x95a5a6 }
// Pipeline order. The first five always show; the rest only when they ran.
const JOBS = [['client', 'Client'], ['backend', 'Backend'], ['database', 'Database'], ['e2e', 'E2E'], ['visual', 'Visual'],
  ['report', 'Report'], ['publish', 'Publish'], ['workflows', 'Workflow checks'], ['skips', 'Skipped tests']]
const ALWAYS_SHOWN = 5
const TRIGGERS = { push: 'push', schedule: 'scheduled', workflow_dispatch: 'manual' }
const WEBHOOK = /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/

export const emoji = (result) => EMOJI[result] ?? '❔'

export function overall(needs) {
  const results = Object.values(needs).map((need) => need.result)
  if (results.includes('failure')) return 'failed'
  if (results.includes('cancelled')) return 'cancelled'
  return 'passed'
}

// "changes": only a failure, or the first success after a failure, is worth a message.
export function shouldPost({ mode, status, previous }) {
  if (mode === 'never') return false
  if (mode === 'always') return true
  return status === 'failed' || (status === 'passed' && previous === 'failure')
}

export function jobLines(needs) {
  return JOBS.flatMap(([key, label], index) => {
    const result = needs[key]?.result
    if (!result || (result === 'skipped' && index >= ALWAYS_SHOWN)) return []
    const name = key === 'visual' && result === 'skipped' ? 'Visual (paused)' : label
    return [{ key, text: `${emoji(result)} ${name}`, short: `${emoji(result)} ${key === 'visual' ? 'Visual' : label}`, result }]
  })
}

const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

export function duration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export function buildPayload({ needs, trigger, branch, sha, subject, startedAt, now = Date.now(), runUrl, jobs = [], tests = [], previous = '', skipped = '' }) {
  const status = overall(needs)
  const recovered = status === 'passed' && previous === 'failure' && trigger === 'schedule'
  const lines = jobLines(needs)
  const failed = failedJobs(jobs)
  const failedList = failed.length
    ? failed.map((job) => (job.url ? `[${clean(job.name, 80)}](${job.url})` : clean(job.name, 80)))
    : lines.filter((line) => line.result === 'failure').map((line) => line.key)
  const failedTestLines = tests.slice(0, 8).map((name) => clean(name, 120))
  const failedField = [...failedList.map((item) => `• ${item}`), ...(failedTestLines.length ? ['', '**Failing tests**', ...failedTestLines.map((name) => `• ${name}`)] : []),
    ...(tests.length > 8 ? [`…and ${tests.length - 8} more`] : [])].join('\n')
  const run = githubUrl(runUrl)
  const fields = [
    { name: 'Trigger', value: TRIGGERS[trigger] ?? clean(trigger, 40), inline: true },
    { name: 'Branch', value: clean(branch, 100) || 'unknown', inline: true },
    { name: 'Duration', value: startedAt ? duration(now - Date.parse(startedAt)) : 'unknown', inline: true },
    { name: 'Commit', value: cut(`\`${clean(sha, 40).slice(0, 7)}\` ${clean(subject, 120)}`, 1024) },
    { name: 'Jobs', value: cut(lines.map((line) => line.text).join('\n'), 1024) },
  ]
  if (status === 'failed' && failedField) fields.push({ name: 'Failed', value: cut(failedField, 1024) })
  if (skipped) fields.push({ name: 'Skipped tests', value: `${skipped} skipped in tests/e2e`, inline: true })
  if (run) fields.push({ name: 'Run', value: `[Open run](${run})` })
  const word = recovered ? 'PASSED, back to green' : status.toUpperCase()
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: `${status === 'passed' ? '✅' : status === 'failed' ? '❌' : '⚠️'} Policy Platform: ${word}`,
      color: COLOR[status],
      description: cut(lines.map((line) => line.short).join('  '), 4096),
      fields,
      ...(run ? { url: run } : {}),
      timestamp: new Date(now).toISOString(),
    }],
  }
}

async function main() {
  const env = process.env
  const dry = process.argv.includes('--dry-run')
  const needs = JSON.parse(env.NEEDS || '{}')
  const trigger = env.TRIGGER ?? ''
  const repo = env.REPO ?? ''
  const runUrl = `https://github.com/${repo}/actions/runs/${env.RUN_ID}`
  const status = overall(needs)
  const previous = dry || trigger !== 'schedule' ? env.PREVIOUS ?? '' : previousScheduled({ repo, workflow: 'ci.yml', runId: env.RUN_ID })
  if (!shouldPost({ mode: env.NOTIFY_MODE ?? 'always', status, previous })) return console.log(`Not posting: ${status} run, notify mode "${env.NOTIFY_MODE}", previous "${previous || 'unknown'}".`)
  if (!dry && !env.DISCORD_WEBHOOK_URL) return console.log('DISCORD_WEBHOOK_URL is not set; no Discord message.')
  if (!dry && !WEBHOOK.test(env.DISCORD_WEBHOOK_URL)) return console.log('::warning::DISCORD_WEBHOOK_URL is not a Discord webhook address; no message sent.')

  const jobs = status !== 'failed' ? [] : env.JOBS_JSON ? JSON.parse(readFileSync(env.JOBS_JSON, 'utf8')) : dry ? [] : fetchJobs({ repo, runId: env.RUN_ID, attempt: env.RUN_ATTEMPT ?? 1 })
  const payload = buildPayload({
    needs, trigger, previous, runUrl, jobs, skipped: env.SKIPPED_TESTS ?? '', tests: readTests(env.REPORT_JSON), branch: env.BRANCH, sha: env.SHA,
    subject: env.COMMIT_SUBJECT, startedAt: env.RUN_STARTED_AT || (dry ? '' : runStartedAt({ repo, runId: env.RUN_ID })),
  })
  if (dry) return console.log(JSON.stringify(payload, null, 2))
  const response = await fetch(env.DISCORD_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000) })
  console.log(response.ok ? 'Posted to Discord.' : `::warning::Discord answered ${response.status}; no message posted.`)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Whatever happens here must not fail the pipeline, and the error text could contain the URL.
  main().catch(() => console.log('::warning::Could not post to Discord.'))
}
