// Decides which CI jobs run. ci.yml's jobs only look at these answers, so the rules live in
// .github/ci-rules.yml and nowhere else. No dependencies.
//
// CLI (used by the "plan" job). Environment:
//   EVENT_NAME      github.event_name
//   AFFECTED        JSON list of Nx projects the pull request affects
//   PR_LABELS       JSON list of the pull request's label names (set by people: ci:full, ci:skip-e2e)
//   HEAD_REPO, REPO, ACTOR   to tell forks and Dependabot apart
//   DISPATCH_JOBS   the "jobs" choice of a manual run
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { loadRules } from './rules.mjs'

const EVENTS = { pull_request: 'pull_request', push: 'push', schedule: 'schedule', workflow_dispatch: 'manual' }
export const LABEL_FULL = 'ci:full'
export const LABEL_SKIP_E2E = 'ci:skip-e2e'

export function plan({ rules, event, affected = [], labels = [], trusted = true, choice = 'all' }) {
  const trigger = EVENTS[event]
  if (!trigger) throw new Error(`Unsupported event: ${event}`)
  const isPr = trigger === 'pull_request'
  const full = isPr && labels.includes(LABEL_FULL)
  const skipE2e = isPr && labels.includes(LABEL_SKIP_E2E)
  const notes = []
  if (full) notes.push(`Label \`${LABEL_FULL}\`: every job whose rule says "affected" runs.`)
  if (skipE2e) notes.push(`Label \`${LABEL_SKIP_E2E}\`: E2E and the test report are skipped for this pull request. CI result still passes.`)
  if (trigger === 'manual' && choice !== 'all') notes.push(`Manual run: only \`${choice}\`.`)

  const decided = {}
  for (const [name, job] of Object.entries(rules.jobs)) {
    const rule = job[trigger]
    let run = rule === 'yes' || (rule === 'trusted' && (!isPr || trusted)) ||
      (rule.startsWith('modified:') && affected.includes(rule.slice('modified:'.length))) ||
      (rule.startsWith('affected:') && (full || rule.slice(9).split(',').some((project) => affected.includes(project))))
    if (skipE2e && name.startsWith('e2e')) run = false
    if (run && trigger === 'manual' && choice !== 'all' && !job.needs) run = job.choice === '*' || (job.choice ?? '').split(',').includes(choice)
    decided[name] = run
  }
  decided.e2e = decided.e2e_mock || decided.e2e_stack
  // A job that follows another (report after e2e) runs only if that one does. The table lists
  // the followed job first, so one pass in order is enough.
  for (const [name, job] of Object.entries(rules.jobs)) if (job.needs) decided[name] = decided[name] && decided[job.needs]
  return { jobs: decided, notify: rules.notify[trigger] ?? 'never', trigger, notes }
}

function main() {
  const { EVENT_NAME, HEAD_REPO = '', REPO = '', ACTOR = '', DISPATCH_JOBS = 'all' } = process.env
  const list = (name) => JSON.parse(process.env[name] || '[]') ?? []
  const trusted = !EVENT_NAME?.startsWith('pull_request') || (HEAD_REPO === REPO && ACTOR !== 'dependabot[bot]')
  const result = plan({
    rules: loadRules(), event: EVENT_NAME, affected: list('AFFECTED'), labels: list('PR_LABELS'), trusted, choice: DISPATCH_JOBS || 'all',
  })
  const lines = Object.entries(result.jobs).map(([name, run]) => `${name}=${run}`)
  lines.push(`notify_mode=${result.notify}`)
  const summary = [
    `### Plan (${result.trigger})`, '', '| Job | Runs |', '| --- | --- |',
    ...Object.entries(result.jobs).map(([name, run]) => `| ${name} | ${run ? 'yes' : 'skipped'} |`),
    ...result.notes.map((note) => `\n${note}`), '',
  ].join('\n')
  console.log(lines.join('\n'))
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
