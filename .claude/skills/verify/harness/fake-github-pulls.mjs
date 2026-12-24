// Checks, mergeability, and the writes on a pull request, as the fake GitHub plays them.
const run = (name, workflow, status, conclusion, required, seconds = 60) => ({ kind: 'run', name, workflow, status, conclusion, required, seconds })

export const FULL_PERMISSIONS = { metadata: 'read', members: 'read', pull_requests: 'write', contents: 'write', checks: 'write', statuses: 'read', actions: 'read' }
export const USER_LOGIN = 'mona-reviewer'

export function sampleChecks(number) {
  if (number === 12) {
    return [
      run('Lint and build', 'CI', 'COMPLETED', 'SUCCESS', true, 74),
      run('Unit tests', 'CI', 'IN_PROGRESS', null, true, 40),
      run('Deploy preview', 'Preview', 'QUEUED', null, false),
      { kind: 'status', name: 'ci/security-scan', state: 'SUCCESS', description: 'No findings', required: false },
    ]
  }
  if (number === 15) return [run('Lint and build', 'CI', 'COMPLETED', 'SUCCESS', true), run('Unit tests', 'CI', 'COMPLETED', 'FAILURE', true, 132), run('Docs', 'CI', 'COMPLETED', 'SKIPPED', false, 0)]
  return [run('Lint and build', 'CI', 'COMPLETED', 'SUCCESS', true, 52), run('Optional benchmark', 'Benchmarks', 'COMPLETED', 'CANCELLED', false, 12)]
}

export const headSha = (pull) => pull.sha ?? `${pull.number}`.padStart(40, 'f')

const outcome = (check) => check.kind === 'status'
  ? check.state === 'SUCCESS' ? 'ok' : check.state === 'PENDING' ? 'running' : 'bad'
  : check.status !== 'COMPLETED' ? 'running' : ['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(check.conclusion) ? 'ok' : 'bad'

function mergeState(pull) {
  if (pull.draft) return 'DRAFT'
  if (pull.mergeable === 'CONFLICTING') return 'DIRTY'
  const required = pull.checks.filter((check) => check.required)
  if (required.some((check) => outcome(check) !== 'ok') || ['REVIEW_REQUIRED', 'CHANGES_REQUESTED'].includes(pull.reviewDecision)) return 'BLOCKED'
  return pull.checks.some((check) => outcome(check) !== 'ok') ? 'UNSTABLE' : 'CLEAN'
}

const rollupState = (checks) => checks.some((c) => outcome(c) === 'running') ? 'PENDING' : checks.some((c) => outcome(c) === 'bad' && c.required) ? 'FAILURE' : 'SUCCESS'

function checkNode(check, repo, pull) {
  const url = `https://github.com/${repo.owner}/${repo.name}/pull/${pull.number}/checks?check=${encodeURIComponent(check.name)}`
  const index = pull.checks.indexOf(check)
  const [runId, jobId] = [9000 + pull.number, pull.number * 100 + index]
  if (check.kind === 'status') return { __typename: 'StatusContext', context: check.name, state: check.state, targetUrl: url, description: check.description, isRequired: check.required }
  const started = check.status === 'QUEUED' ? null : Date.now() - check.seconds * 1000
  return {
    __typename: 'CheckRun', databaseId: jobId, name: check.name, status: check.status, conclusion: check.conclusion, isRequired: check.required,
    detailsUrl: `https://github.com/${repo.owner}/${repo.name}/actions/runs/${runId}/job/${jobId}`,
    title: check.title ?? null, summary: check.summary ?? null, text: check.text ?? null,
    startedAt: started && new Date(started).toISOString(), completedAt: check.status === 'COMPLETED' ? new Date(started + check.seconds * 1000).toISOString() : null,
    checkSuite: { app: { name: 'GitHub Actions' }, workflowRun: { databaseId: runId, workflow: { name: check.workflow } } },
  }
}

export function graphql(state, { query, variables }, viewer) {
  const { owner, name, number } = variables
  const repo = viewer.repositories.find((item) => item.owner === owner && item.name === name)
  const pull = repo?.pulls.find((item) => item.number === number)
  if (!pull) return { data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a Repository.' }] }
  const canReadChecks = Boolean(viewer.installation.permissions.checks)
  const rollup = canReadChecks && pull.checks.length
    ? { state: rollupState(pull.checks), contexts: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: pull.checks.map((check) => checkNode(check, repo, pull)) } }
    : null
  const commits = { nodes: [{ commit: { statusCheckRollup: rollup } }] }
  const errors = canReadChecks ? undefined : [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }]
  if (query.includes('PullRequestChecksState')) return { data: { repository: { pullRequest: { commits } } }, errors }
  // An installation may override the global role, merge methods and refusal, for one test's own account.
  const role = viewer.installation.userPermission ?? state.userPermission
  const methods = viewer.installation.methods ?? state.methods
  const canWrite = viewer.user && ['ADMIN', 'MAINTAIN', 'WRITE'].includes(role)
  return {
    errors,
    data: {
      repository: {
        viewerPermission: viewer.user ? role : 'READ',
        mergeCommitAllowed: methods.includes('merge'), squashMergeAllowed: methods.includes('squash'), rebaseMergeAllowed: methods.includes('rebase'),
        pullRequest: {
          title: pull.title, state: pull.mergedAt ? 'MERGED' : pull.state.toUpperCase(), isDraft: pull.draft,
          mergeable: pull.mergeable ?? 'MERGEABLE', mergeStateStatus: mergeState(pull), reviewDecision: pull.reviewDecision ?? null,
          viewerCanUpdate: pull.viewerCanUpdate ?? canWrite, headRefOid: headSha(pull), headRefName: pull.head, baseRefName: 'main',
          mergeTitle: `Merge pull request #${pull.number} from ${owner}/${pull.head}`, mergeBody: pull.title,
          squashTitle: `${pull.title} (#${pull.number})`, squashBody: '* first commit', commits,
        },
      },
    },
  }
}

/** PUT .../merge and PATCH .../pulls/:number. Returns [status, body]. */
export function write(state, { method, merge, body, repo, pull, installation, user }) {
  const permission = merge ? 'contents' : 'pull_requests'
  if (!user) {
    state.botWrites += 1
    return [403, { message: 'Resource not accessible by integration' }]
  }
  if (installation.permissions[permission] !== 'write') return [403, { message: 'Resource not accessible by integration' }]
  if (!['ADMIN', 'MAINTAIN', 'WRITE'].includes(installation.userPermission ?? state.userPermission)) return [403, { message: 'You do not have permission to change this pull request.' }]
  const refusal = installation.refuseWith ?? state.refuseWith
  if (refusal) return [405, { message: refusal }]
  const now = new Date().toISOString()
  const record = (action, extra = {}) => {
    const entry = { action, repository: repo.name, number: pull.number, by: USER_LOGIN, ...extra }
    state.writes.push(entry)
    ;(installation.writes ??= []).push(entry)
  }
  if (merge) {
    if (method !== 'PUT') return [404, { message: 'Not Found' }]
    if (pull.state !== 'open') return [405, { message: 'Pull Request is not mergeable' }]
    if (body.sha !== headSha(pull)) return [409, { message: 'Head branch was modified. Review and try the merge again.' }]
    if (!(installation.methods ?? state.methods).includes(body.merge_method)) return [405, { message: `${body.merge_method} merges are not allowed on this repository.` }]
    if (['BLOCKED', 'DIRTY', 'DRAFT'].includes(mergeState(pull))) return [405, { message: 'Pull Request is not mergeable' }]
    Object.assign(pull, { state: 'closed', mergedAt: now, closedAt: now, updatedAt: now })
    record('merge', { method: body.merge_method, title: body.commit_title ?? null, message: body.commit_message ?? null })
    return [200, { merged: true, message: 'Pull Request successfully merged' }]
  }
  if (body.state === 'open' && pull.branchDeleted) return [422, { message: 'Validation Failed', errors: [{ message: 'state cannot be changed. The head branch was deleted.' }] }]
  if (pull.mergedAt) return [422, { message: 'Validation Failed', errors: [{ message: 'state cannot be changed. The pull request has been merged.' }] }]
  Object.assign(pull, { state: body.state, closedAt: body.state === 'closed' ? now : null, updatedAt: now })
  record(body.state === 'closed' ? 'close' : 'reopen')
  return [200, {}]
}
