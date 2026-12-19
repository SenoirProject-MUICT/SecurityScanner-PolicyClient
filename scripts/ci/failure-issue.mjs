// Keeps ONE issue per trigger type ("Scheduled pipeline failing: <workflow>" for schedule,
// "Pipeline failing: <workflow>" for main pushes). A failing run opens it or adds a comment;
// a green scheduled run closes it (plus any legacy "Pipeline failing: <workflow>" issue). No dependencies.
// Environment: NEEDS (optional; derived from Actions API jobs when omitted), TRIGGER, WORKFLOW, REPO,
// RUN_ID, RUN_ATTEMPT, RUN_STARTED_AT, WORKFLOW_CONCLUSION, GH_TOKEN, REPORT_JSON (optional).
// Needs only "issues: write" (plus actions: read to list the failed jobs).
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { clean, failedJobs, fetchJobs, githubUrl, hasLegacyJobRun, needsFromJobs, overallStatus, readTests } from './failures.mjs'
import { loadRules } from './rules.mjs'

export const LABEL = 'ci-failure'
export const LEGACY_TITLE = (workflow) => `Pipeline failing: ${workflow}`
export const title = (workflow, trigger = 'push') => (trigger === 'schedule' ? `Scheduled pipeline failing: ${workflow}` : LEGACY_TITLE(workflow))

const EVENT_MAP = { pull_request: 'pull_request', push: 'push', schedule: 'schedule', workflow_dispatch: 'manual' }
const BANGKOK_FMT = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

export function formatTimestamp(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value)
  const bkk = BANGKOK_FMT.format(date)
  const utc = date.toISOString().replace(/\.\d{3}Z$/, 'Z')
  return `${bkk} +07 (Asia/Bangkok) · ${utc}`
}

export function failureBody({ runUrl, trigger, sha, failedAt, startedAt, jobs, tests = [] }) {
  const run = githubUrl(runUrl)
  const heading = trigger === 'schedule' ? '**Scheduled pipeline failure**' : '**Main pipeline failure**'
  const lines = [
    `${heading}${sha ? ` at \`${clean(sha, 40).slice(0, 7)}\`` : ''}${run ? `: [open the run](${run})` : '.'}`,
    `**When:** ${formatTimestamp(failedAt ?? startedAt ?? new Date())}`,
    '',
    '**Failed jobs**',
  ]
  const list = failedJobs(jobs)
  lines.push(...(list.length ? list.map((job) => `- ${job.url ? `[${clean(job.name, 100)}](${job.url})` : clean(job.name, 100)}`) : ['- (job list not available; see the run)']))
  if (tests.length) lines.push('', '**Failing tests**', ...tests.slice(0, 30).map((name) => `- ${clean(name, 160)}`), ...(tests.length > 30 ? [`- …and ${tests.length - 30} more`] : []))
  return lines.join('\n')
}

export const greenBody = (runUrl, recoveredAt = new Date()) =>
  `The scheduled run is green again at ${formatTimestamp(recoveredAt)}${githubUrl(runUrl) ? `: [open the run](${githubUrl(runUrl)})` : ''}. Closing this issue.`

// What to do given the run's overall result, whether an issue is open, and what triggered it.
export function decide({ failed, trigger, hasIssue }) {
  if (failed) return hasIssue ? 'comment' : 'create'
  return hasIssue && trigger === 'schedule' ? 'close' : 'nothing'
}

// On a green scheduled run, close the scheduled failure issue and any legacy "Pipeline failing" issue.
export function issuesToClose({ openIssues, workflow, trigger, failed, cancelled }) {
  if (failed || cancelled || trigger !== 'schedule') return []
  const wantedTitles = new Set([title(workflow, 'schedule'), LEGACY_TITLE(workflow)])
  return (openIssues ?? []).filter((issue) => wantedTitles.has(issue.title))
}

const gh = (args, input) => execFileSync('gh', ['api', ...args, ...(input ? ['--input', '-'] : [])], { encoding: 'utf8', input: input && JSON.stringify(input), stdio: ['pipe', 'pipe', 'pipe'] }).trim()

function main() {
  const { NEEDS, TRIGGER = '', WORKFLOW = 'Policy Platform', REPO, RUN_ID, RUN_ATTEMPT = '1', RUN_STARTED_AT, WORKFLOW_CONCLUSION = '', REPORT_JSON } = process.env
  let fetchedJobs = null
  let needs
  if (NEEDS) {
    needs = JSON.parse(NEEDS)
  } else {
    fetchedJobs = fetchJobs({ repo: REPO, runId: RUN_ID, attempt: RUN_ATTEMPT })
    if (hasLegacyJobRun(fetchedJobs, 'Pipeline issue')) {
      return console.log('Issue tracking skipped: triggering run already ran Pipeline issue.')
    }
    needs = needsFromJobs(fetchedJobs)
  }

  const mappedTrigger = EVENT_MAP[TRIGGER]
  const issueRule = mappedTrigger ? loadRules().jobs.issue?.[mappedTrigger] : 'no'
  const planFailed = Boolean(needs.plan?.result && needs.plan.result !== 'success')
  if (issueRule !== 'yes' && !(planFailed && TRIGGER !== 'pull_request')) {
    return console.log(`Issue tracking skipped for trigger "${TRIGGER || 'unknown'}" (rule: ${issueRule ?? 'none'}).`)
  }

  const status = overallStatus(needs, WORKFLOW_CONCLUSION)
  const failed = status === 'failed'
  const cancelled = status === 'cancelled'
  if (!failed && cancelled) return console.log('Cancelled run; leaving the issue as it is.')

  const openIssues = gh([`repos/${REPO}/issues`, '-X', 'GET', '-f', 'state=open', '-f', `labels=${LABEL}`, '-f', 'per_page=100', '--jq', '.[] | select(.pull_request | not) | {number, title}'])
    .split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const wanted = title(WORKFLOW, TRIGGER)
  const open = openIssues.find((issue) => issue.title === wanted)
  const runUrl = `https://github.com/${REPO}/actions/runs/${RUN_ID}`

  if (failed) {
    const action = decide({ failed, trigger: TRIGGER, hasIssue: Boolean(open) })
    console.log(`Issue action: ${action}`)
    const jobs = fetchedJobs ?? fetchJobs({ repo: REPO, runId: RUN_ID, attempt: RUN_ATTEMPT })
    const body = failureBody({ runUrl, trigger: TRIGGER, sha: process.env.SHA, startedAt: RUN_STARTED_AT, jobs, tests: readTests(REPORT_JSON) })
    if (action === 'comment') return gh([`repos/${REPO}/issues/${open.number}/comments`, '--method', 'POST'], { body })
    try { gh([`repos/${REPO}/labels`, '--method', 'POST'], { name: LABEL, color: 'b60205', description: 'Opened by CI when the pipeline fails' }) } catch { /* exists */ }
    gh([`repos/${REPO}/issues`, '--method', 'POST'], { title: wanted, body, labels: [LABEL] })
    return
  }

  const targets = issuesToClose({ openIssues, workflow: WORKFLOW, trigger: TRIGGER, failed, cancelled })
  if (!targets.length) return console.log('Issue action: nothing')
  console.log(`Issue action: close (${targets.map((issue) => `#${issue.number}`).join(', ')})`)
  for (const target of targets) {
    gh([`repos/${REPO}/issues/${target.number}/comments`, '--method', 'POST'], { body: greenBody(runUrl) })
    gh([`repos/${REPO}/issues/${target.number}`, '--method', 'PATCH'], { state: 'closed', state_reason: 'completed' })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
