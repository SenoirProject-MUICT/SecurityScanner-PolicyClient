import { ApiError } from '@/libs/api/client'
import type { components } from '@/libs/api/scanner.generated'
import type { ScanAgainResult, ScanRun } from './scanner'
import type { PullRequestCheck, ReviewRequest } from './types'

/** A test can pick a scenario for this tab only (sessionStorage `mock-scenario:<name>`). */
export function mockScenario(name: string) {
  try { return window.sessionStorage.getItem(`mock-scenario:${name}`) } catch { return null }
}

type MockAttempt = ScanAgainResult & { at: number }
type MockRerun = MockAttempt & { earlierAttempts?: MockAttempt[] }

const mockRerunKey = (request: ReviewRequest) => `mock-scan-rerun:${request.workspaceId}:${request.id}:${request.headSha}`
const mockRunUrl = (request: ReviewRequest, runId: number) => `https://github.com/${request.repositoryFullName}/actions/runs/${runId}`
const mockRerunRefusals: Record<string, [number, string, number?]> = {
  already_started: [409, 'Priya Shah already started this scan.'],
  already_running: [409, 'This scan is already running.'],
  try_again: [429, 'Another scan request is still going. Try again in a moment.', 1],
  workflow_off: [409, 'The scanner workflow is off on GitHub. Turn it on, then try again.'],
  permission_missing: [409, 'Zentra can’t start scans yet. A GitHub owner of northwind must accept the Actions permission.'],
  permission_app: [409, 'The GitHub App needs Actions: Read and write. The platform owner adds it in the App’s GitHub settings, then a GitHub owner of northwind accepts the request on GitHub.'],
  too_many_scans: [429, '20 scans in the last hour. Try again in 12 minutes.', 720],
  no_answer: [504, 'GitHub didn’t answer. The scan may have started, so check again in a minute.'],
  no_scan: [409, 'There is no scan to run again.'],
  pr_closed: [409, 'The pull request is closed.'],
  repository_disconnected: [409, 'Reconnect GitHub for this repository, then try again.'],
  head_changed: [409, 'A newer commit was pushed. It gets its own scan.'],
  run_missing: [409, 'Can’t scan again. GitHub no longer has this run. Push a commit.'],
  run_too_old_after_press: [409, 'Can’t scan again. Older than 30 days. Push a commit.'],
  run_limit_after_press: [409, 'Can’t scan again. GitHub’s limit of 50 runs is reached. Push a commit.'],
  base_changed_after_press: [409, 'Can’t scan again. The target branch changed. Push a commit.'],
  fork_after_press: [409, 'This pull request comes from a fork.'],
  workflow_changed_after_press: [409, 'This pull request changed the scanner workflow.'],
  workflow_only_on_branch_after_press: [409, 'The scanner workflow only exists on this branch.'],
  github_busy: [429, 'GitHub is busy. Try again in a minute.', 60],
  github_unavailable: [502, 'GitHub didn’t answer. Try again in a minute.'],
  github_refused: [409, 'GitHub did not start the scan.'],
  session_expired: [401, 'Sign in to continue.'],
  forbidden: [403, 'Only a security admin or the owner can scan again.'],
  not_found: [404, 'Pull request not found.'],
}

export function mockScanAgain(request: ReviewRequest, scan: ScanRun): ScanAgainResult {
  const scenario = mockScenario('scan-again') ?? ''
  const refusal = Object.hasOwn(mockRerunRefusals, scenario) ? mockRerunRefusals[scenario] : undefined
  if (refusal) {
    const [status, message, retryAfterSeconds] = refusal
    throw new ApiError(message, status, {
      code: scenario === 'permission_app' ? 'permission_missing' : scenario.replace(/_after_press$/, ''),
      retryAfterSeconds,
      url: scenario.startsWith('permission_') ? 'https://github.com/settings/installations' : undefined,
    })
  }
  const saved = window.sessionStorage.getItem(mockRerunKey(request))
  const previous: MockRerun | null = saved ? JSON.parse(saved) : null
  if (previous && previous.attempt > scan.run_attempt) {
    throw new ApiError(`${previous.startedBy} already started this scan.`, 409, { code: 'already_started' })
  }
  const result = {
    headSha: scan.head_sha, runId: scan.provider_run_id, attempt: scan.run_attempt + 1,
    url: mockRunUrl(request, scan.provider_run_id), startedBy: 'Alex Morgan',
  }
  const earlierAttempts = previous ? [{ ...previous, earlierAttempts: undefined }, ...(previous.earlierAttempts ?? [])] : []
  // Simulates a re-run whose workflow_run webhook never imports a new attempt.
  if (scenario !== 'never_imports') window.sessionStorage.setItem(mockRerunKey(request), JSON.stringify({ ...result, at: Date.now(), earlierAttempts }))
  if (scenario === 'no_answer_started') throw new ApiError(mockRerunRefusals.no_answer[1], 504, { code: 'no_answer' })
  return result
}

export function mockScans(request: ReviewRequest): ScanRun[] {
  const mode = mockScenario('scans') ?? (request.number === 214 ? 'scan-error' : null)
  if ((request.number !== 131 && request.number !== 214) || mode === 'none') return []
  const trusted: components['schemas']['ScanRun'] = {
    id: 'mock-trusted-scan', repository_id: request.repositoryId, merge_request_id: request.id,
    provider_run_id: 48, run_attempt: 1, pr_number: request.number, head_sha: request.headSha,
    base_sha: request.baseSha, workflow_path: '.github/workflows/skillscan.yml', check_run_id: 148,
    status: 'completed', authority: 'trusted', advisory_reason: null, verdict: 'review',
    reasons: ['The policy library copy needs review.'], severity_counts: { medium: 1, low: 1 },
    category_counts: { 'Policy wording': 2 }, finding_count_total: 2, findings_truncated: false,
    scanner_version: '1.4.0', rulepack_version: null, policy_source: 'built-in default',
    policy_version: null, policy_hash: null, content_hash: null, created_at: request.updatedAt,
    started_at: request.updatedAt, completed_at: request.updatedAt, superseded_at: null, is_current_trusted: true,
  }
  if (mode === 'scanning' || mode === 'scanning-stalled' || mode === 'scanning-stalled-advisory') {
    const age = mode === 'scanning' ? 60_000 : 31 * 60_000
    const advisory = mode === 'scanning-stalled-advisory'
    const started = new Date(Date.now() - age).toISOString()
    const scanning: ScanRun = {
      ...trusted, id: 'mock-scanning-scan', status: 'scanning', verdict: null,
      authority: advisory ? 'advisory' : 'trusted', advisory_reason: advisory ? 'fork' : null,
      reasons: [], severity_counts: {}, category_counts: {}, finding_count_total: 0,
      is_current_trusted: false, created_at: started, started_at: started, completed_at: null,
    }
    const saved = advisory ? null : window.sessionStorage.getItem(mockRerunKey(request))
    if (!saved) return [scanning]
    const rerun: MockRerun = JSON.parse(saved)
    const done = Date.now() - rerun.at >= 4_000
    return [rerun, ...(rerun.earlierAttempts ?? [])].map((attempt, index): ScanRun => ({
      ...scanning, id: `mock-rerun-scan-${attempt.attempt}`, run_attempt: attempt.attempt,
      status: index === 0 && !done ? 'scanning' : 'completed',
      verdict: index === 0 && !done ? null : 'allow',
      is_current_trusted: index === 0,
      requested_by_name: attempt.startedBy,
      created_at: new Date(attempt.at).toISOString(),
      started_at: new Date(attempt.at).toISOString(),
      completed_at: index === 0 && !done ? null : new Date(attempt.at + 4_000).toISOString(),
    }))
  }
  if (mode === 'completed-unordered') {
    // Two trusted runs of the same head: 102 finishes first, 101 finishes later and is current.
    const now = Date.now()
    return [
      { ...trusted, id: 'mock-early-finisher', provider_run_id: 102, check_run_id: 1021,
        started_at: new Date(now - 180_000).toISOString(), completed_at: new Date(now - 120_000).toISOString(),
        verdict: 'block', reasons: ['Changes need attention.'], severity_counts: { high: 1 },
        category_counts: { 'Policy wording': 1 }, finding_count_total: 1, is_current_trusted: false },
      { ...trusted, id: 'mock-late-finisher', provider_run_id: 101, check_run_id: 1011,
        started_at: new Date(now - 60_000).toISOString(), completed_at: new Date(now - 1_000).toISOString(),
        verdict: 'allow', reasons: [], severity_counts: {}, category_counts: {}, finding_count_total: 0, is_current_trusted: true },
    ]
  }
  if (mode === 'scan-error' || mode === 'scan-error-with-findings' || mode === 'scan-blocked') {
    const scenario = mockScenario('scan-again')
    const older = scenario === 'run_too_old' ? new Date(Date.now() - 31 * 86_400_000).toISOString() : new Date().toISOString()
    const original: ScanRun = {
      ...trusted,
      started_at: older,
      run_attempt: scenario === 'run_limit' ? 51 : 1,
      verdict: mode === 'scan-blocked' ? 'block' : 'error',
      reasons: mode !== 'scan-blocked' ? ['Intent analysis did not answer.'] : ['Changes need attention.'],
      severity_counts: {}, category_counts: {}, finding_count_total: mode === 'scan-error-with-findings' ? null : 0,
    }
    if (scenario === 'base_changed' || scenario === 'workflow_changed' || scenario === 'fork') {
      return [{ ...original, advisory_reason: scenario, authority: 'advisory', is_current_trusted: false }]
    }
    const saved = window.sessionStorage.getItem(mockRerunKey(request))
    if (!saved) return [original]
    const rerun: MockRerun = JSON.parse(saved)
    const done = Date.now() - rerun.at >= 4_000
    return [rerun, ...(rerun.earlierAttempts ?? [])].map((attempt, index): ScanRun => ({
      ...original, id: `mock-rerun-scan-${attempt.attempt}`, run_attempt: attempt.attempt,
      status: index === 0 && !done ? 'scanning' : 'completed',
      verdict: index === 0 && !done ? null : 'allow', reasons: [], finding_count_total: 0, is_current_trusted: index === 0,
      blocked_before: mode === 'scan-blocked', requested_by_name: attempt.startedBy,
      started_at: new Date(attempt.at).toISOString(),
    })).concat({ ...original, is_current_trusted: false })
  }
  const advisoryReason = mockScenario('scans') === 'opened-later' ? 'opened_after_scan' : 'fork'
  return [{ ...trusted, id: 'mock-advisory-scan', provider_run_id: 49, check_run_id: 149,
    authority: 'advisory', advisory_reason: advisoryReason, verdict: 'allow', is_current_trusted: false,
    reasons: [], severity_counts: {}, category_counts: {}, finding_count_total: 0,
  }, trusted]
}

export const mockFindings: components['schemas']['ScanFinding'][] = [
  { path: 'src/components/policies-section.tsx', line_start: 120, line_end: 120, rule_id: 'PW-001',
    severity: 'medium', level: null, message: 'The heading can be clearer.', evidence: '<h2>Start your policy library</h2>', truncated: false },
  { path: 'src/assets/library-empty.png', line_start: 1, line_end: 1, rule_id: 'PW-002',
    severity: 'low', level: null, message: 'Check the illustration’s alternative text.', evidence: null, truncated: false },
]

export function mockChecks(request: ReviewRequest): components['schemas']['PullRequestChecks'] {
  const empty = { head_sha: request.headSha, runs: [], too_many_runs: false }
  if (mockScenario('checks') === 'repeated-runs') return { ...empty, runs: repeatedRuns(request) }
  if (request.number !== 131) return empty
  const repo = `https://github.com/${request.repositoryFullName}`
  const success = { status: 'completed', conclusion: 'success', duration_seconds: 72 }
  const running = { status: 'in_progress', duration_seconds: 42 }
  // Tests: the workflow's second attempt re-ran only its decision job, so the scan stays attempt 1.
  const scanAttempt = window.sessionStorage.getItem('e2e-decision-rerun') ? 2 : 1
  return { ...empty, runs: [
    { ...running, name: 'CI', id: 50, run_attempt: 1, html_url: `${repo}/actions/runs/50`, too_many_jobs: false, jobs: [
      { ...success, name: 'Build', id: 501, html_url: `${repo}/actions/runs/50/job/501`, is_scanner: false, steps: [] },
      { ...running, name: 'Unit tests', id: 502, html_url: `${repo}/actions/runs/50/job/502`, is_scanner: false, steps: [
        { ...success, name: 'Check out code', number: 1, duration_seconds: 2 },
        { ...running, name: 'Run tests', number: 2 },
        { name: 'Upload results', status: 'queued', number: 3 },
      ] },
    ] },
    { ...success, name: 'Security scanner', id: 48, run_attempt: scanAttempt, html_url: `${repo}/actions/runs/48`, too_many_jobs: false, jobs: [
      { ...success, name: 'Scan', id: 481, html_url: `${repo}/actions/runs/48/job/481`, is_scanner: true, steps: [] },
    ] },
  ] }
}

// One commit with a re-run pull request title: two failed runs, then a passing one.
const repeated = [
  { id: 73, workflow: 'PR title', attempt: 1, jobs: [{ id: 731, name: 'Conventional Commits title', conclusion: 'success', seconds: 2, at: 180 }] },
  { id: 72, workflow: 'PR title', attempt: 2, jobs: [{ id: 721, name: 'Conventional Commits title', conclusion: 'failure', seconds: 4, at: 120 }] },
  { id: 71, workflow: 'PR title', attempt: 1, jobs: [{ id: 711, name: 'Conventional Commits title', conclusion: 'failure', seconds: 3, at: 60 }] },
  { id: 60, workflow: 'CodeQL', attempt: 1, jobs: [{ id: 601, name: 'Analyze (python)', conclusion: 'success', seconds: 48, at: 0 }, { id: 602, name: 'Analyze (javascript-typescript)', conclusion: 'success', seconds: 71, at: 1 }] },
  { id: 62, workflow: 'Policy Platform', attempt: 1, jobs: [{ id: 621, name: 'Plan', conclusion: 'success', seconds: 42, at: 5 }, { id: 622, name: 'Backend / Checks', conclusion: 'success', seconds: 55, at: 50 }, { id: 623, name: 'Database', conclusion: 'skipped', seconds: 0, at: 51 }] },
]

const jobUrl = (request: ReviewRequest, run: number, job: number) => `https://github.com/${request.repositoryFullName}/actions/runs/${run}/job/${job}`

function repeatedRuns(request: ReviewRequest): components['schemas']['PullRequestChecks']['runs'] {
  return repeated.map((run) => ({
    name: run.workflow, id: run.id, run_attempt: run.attempt, status: 'completed', too_many_jobs: false,
    conclusion: run.jobs.some((job) => job.conclusion === 'failure') ? 'failure' : 'success',
    duration_seconds: Math.max(...run.jobs.map((job) => job.seconds)) + 4,
    html_url: `https://github.com/${request.repositoryFullName}/actions/runs/${run.id}`,
    jobs: run.jobs.map((job) => ({ id: job.id, name: job.name, status: 'completed', conclusion: job.conclusion, duration_seconds: job.seconds, html_url: jobUrl(request, run.id, job.id), is_scanner: false, steps: [] })),
  }))
}

/** The same commit as the live status reports it: only the newest run of each check. */
export function repeatedChecks(request: ReviewRequest): PullRequestCheck[] {
  const started = Date.parse(request.updatedAt)
  return repeated.filter((run) => run.id !== 71 && run.id !== 72).flatMap((run) => run.jobs.map((job): PullRequestCheck => ({
    name: job.name, source: run.workflow, status: job.conclusion as PullRequestCheck['status'], required: false,
    startedAt: new Date(started + job.at * 1000).toISOString(), completedAt: new Date(started + (job.at + job.seconds) * 1000).toISOString(),
    url: jobUrl(request, run.id, job.id), description: '', checkRunId: job.id, workflowRunId: run.id, jobId: job.id, conclusion: job.conclusion,
    output: { title: '', summary: '', text: '' },
  })))
}
