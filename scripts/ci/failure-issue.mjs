// Keeps ONE issue, "Pipeline failing: <workflow>", for failing runs on main and scheduled runs.
// A failing run opens it or adds a comment; a green scheduled run closes it. No dependencies.
// Environment: NEEDS, TRIGGER, WORKFLOW, REPO, RUN_ID, RUN_ATTEMPT, GH_TOKEN, REPORT_JSON (optional).
// Needs only "issues: write" (plus actions: read to list the failed jobs).
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { clean, failedJobs, fetchJobs, githubUrl, readTests } from './failures.mjs'

export const LABEL = 'ci-failure'
export const title = (workflow) => `Pipeline failing: ${workflow}`

export function failureBody({ runUrl, trigger, sha, jobs, tests }) {
  const run = githubUrl(runUrl)
  const lines = [`A ${trigger === 'schedule' ? 'scheduled' : 'main'} run failed${sha ? ` at \`${clean(sha, 40).slice(0, 7)}\`` : ''}${run ? `: [open the run](${run})` : '.'}`, '', '**Failed jobs**']
  const list = failedJobs(jobs)
  lines.push(...(list.length ? list.map((job) => `- ${job.url ? `[${clean(job.name, 100)}](${job.url})` : clean(job.name, 100)}`) : ['- (job list not available; see the run)']))
  if (tests.length) lines.push('', '**Failing tests**', ...tests.slice(0, 30).map((name) => `- ${clean(name, 160)}`), ...(tests.length > 30 ? [`- …and ${tests.length - 30} more`] : []))
  return lines.join('\n')
}

export const greenBody = (runUrl) => `The scheduled run is green again${githubUrl(runUrl) ? `: [open the run](${githubUrl(runUrl)})` : ''}. Closing this issue.`

// What to do given the run's overall result, whether an issue is open, and what triggered it.
export function decide({ failed, trigger, hasIssue }) {
  if (failed) return hasIssue ? 'comment' : 'create'
  return hasIssue && trigger === 'schedule' ? 'close' : 'nothing'
}

const gh = (args, input) => execFileSync('gh', ['api', ...args, ...(input ? ['--input', '-'] : [])], { encoding: 'utf8', input: input && JSON.stringify(input), stdio: ['pipe', 'pipe', 'pipe'] }).trim()

function main() {
  const { NEEDS, TRIGGER, WORKFLOW = 'Policy Platform', REPO, RUN_ID, RUN_ATTEMPT = '1', REPORT_JSON } = process.env
  const needs = JSON.parse(NEEDS || '{}')
  const failed = Object.values(needs).some((need) => need.result === 'failure')
  if (!failed && Object.values(needs).some((need) => need.result === 'cancelled')) return console.log('Cancelled run; leaving the issue as it is.')
  const wanted = title(WORKFLOW)
  const open = gh([`repos/${REPO}/issues`, '-X', 'GET', '-f', 'state=open', '-f', `labels=${LABEL}`, '-f', 'per_page=100', '--jq', '.[] | select(.pull_request | not) | {number, title}'])
    .split('\n').filter(Boolean).map((line) => JSON.parse(line)).find((issue) => issue.title === wanted)
  const action = decide({ failed, trigger: TRIGGER, hasIssue: Boolean(open) })
  const runUrl = `https://github.com/${REPO}/actions/runs/${RUN_ID}`
  console.log(`Issue action: ${action}`)
  if (action === 'create' || action === 'comment') {
    const body = failureBody({ runUrl, trigger: TRIGGER, sha: process.env.SHA, jobs: fetchJobs({ repo: REPO, runId: RUN_ID, attempt: RUN_ATTEMPT }), tests: readTests(REPORT_JSON) })
    if (action === 'comment') return gh([`repos/${REPO}/issues/${open.number}/comments`, '--method', 'POST'], { body })
    try { gh([`repos/${REPO}/labels`, '--method', 'POST'], { name: LABEL, color: 'b60205', description: 'Opened by CI when the pipeline fails' }) } catch { /* exists */ }
    gh([`repos/${REPO}/issues`, '--method', 'POST'], { title: wanted, body, labels: [LABEL] })
  } else if (action === 'close') {
    gh([`repos/${REPO}/issues/${open.number}/comments`, '--method', 'POST'], { body: greenBody(runUrl) })
    gh([`repos/${REPO}/issues/${open.number}`, '--method', 'PATCH'], { state: 'closed', state_reason: 'completed' })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
