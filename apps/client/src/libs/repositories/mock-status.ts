import { mockScenario, repeatedChecks } from './mock-scanner'
import type { ChecksState, PullRequestCheck, PullRequestStatus, ReviewRequestDetail } from './types'

// Pull request numbers pick a scenario, so passing, running, and blocked states are all reachable.
export function mockChecksState(number: number): ChecksState {
  return number % 3 === 1 ? 'pending' : number % 3 === 2 ? 'failure' : 'success'
}

export function buildMockStatus(request: ReviewRequestDetail, githubLogin: string | null): PullRequestStatus {
  const repeated = mockScenario('checks') === 'repeated-runs'
  const checksState = repeated ? 'success' : mockChecksState(request.number)
  const check = (name: string, source: string, status: PullRequestCheck['status'], required: boolean, seconds: number, offsetSeconds = 0): PullRequestCheck => {
    const started = Date.parse(request.updatedAt) + offsetSeconds * 1000
    return {
      name, source, status, required, description: '', url: `${request.url}/checks`,
      checkRunId: null, workflowRunId: null, jobId: null, conclusion: null, output: { title: '', summary: '', text: '' },
      startedAt: status === 'queued' ? null : new Date(status === 'in_progress' ? Date.now() - seconds * 1000 : started).toISOString(),
      completedAt: status === 'queued' || status === 'in_progress' ? null : new Date(started + seconds * 1000).toISOString(),
    }
  }
  const checks = repeated ? repeatedChecks(request) : [
    check('Lint and build', 'CI', 'success', true, 74),
    check('Unit tests', 'CI', checksState === 'pending' ? 'in_progress' : checksState === 'failure' ? 'failure' : 'success', true, 132),
    check('Deploy preview', 'CI', checksState === 'pending' ? 'queued' : 'skipped', false, 0),
    // One pull request has a long stage, to exercise the "+n more" fold.
    ...(request.number === 209
      ? Array.from({ length: 6 }, (_, index) => check(`Integration shard ${index + 1}`, 'CI', 'success', false, 40 + index))
      : [
        check('Policy scan', 'Security', checksState === 'pending' ? 'in_progress' : 'success', true, 48, 150),
        check('Secret detection', 'Security', checksState === 'success' ? 'success' : checksState === 'pending' ? 'queued' : 'skipped', false, 22, 160),
        check('Staging build', 'Deploy', checksState === 'success' ? 'success' : checksState === 'pending' ? 'queued' : 'skipped', false, 95, 300),
        check('Smoke checks', 'Deploy', checksState === 'success' ? 'success' : checksState === 'pending' ? 'queued' : 'skipped', false, 31, 310),
      ]),
  ]
  const blocked = (reason: string) => ({ allowed: false, reason })
  const allowed = { allowed: true, reason: null }
  const authorize = blocked('Authorize GitHub to do this under your own account.')
  const merge = request.isDraft ? blocked('This is a draft. Mark it ready for review on GitHub first.')
    : checksState === 'failure' ? blocked('Required checks are failing: Unit tests.')
      : checksState === 'pending' ? blocked('Waiting for required checks: Unit tests.')
        : allowed
  return {
    state: request.state, isDraft: request.isDraft, headSha: request.headSha,
    sourceBranch: request.sourceBranch, targetBranch: request.targetBranch,
    mergeable: 'mergeable', mergeState: merge.allowed ? 'clean' : 'blocked', reviewDecision: null,
    checksState, checksTruncated: false, checks, mergeMethods: ['merge', 'squash', 'rebase'],
    mergeMessages: {
      merge: { title: `Merge pull request #${request.number} from ${request.sourceBranch}`, message: request.title },
      squash: { title: `${request.title} (#${request.number})`, message: request.description },
    },
    githubLogin,
    actions: githubLogin ? { merge, close: allowed, reopen: allowed } : { merge: authorize, close: authorize, reopen: authorize },
    permissions: { missing: [], grant: [], fixedBy: null, url: null, account: 'acme-labs' },
    stale: false,
  }
}
