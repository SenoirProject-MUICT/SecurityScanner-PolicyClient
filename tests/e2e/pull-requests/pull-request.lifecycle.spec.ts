import { buildLifecycle, describeChecks, verdict } from '../../../apps/client/src/libs/repositories/lifecycle'
import type { PullRequestCheck, PullRequestStatus, ReviewRequest } from '../../../apps/client/src/libs/repositories'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Pure logic; runs once.')

const request = { author: { login: 'ana' }, createdAt: new Date().toISOString(), isDraft: false } as ReviewRequest
const check = (name: string, status: PullRequestCheck['status'], required = true) => ({ name, status, required }) as PullRequestCheck
function status(over: Partial<PullRequestStatus>): PullRequestStatus {
  return {
    state: 'open', isDraft: false, targetBranch: 'main', mergeable: 'mergeable', mergeState: 'clean', reviewDecision: null, checksState: 'success',
    checks: [check('Unit tests', 'success')], githubLogin: null,
    actions: { merge: { allowed: false, reason: 'Authorize GitHub to do this under your own account.' }, close: { allowed: false, reason: null }, reopen: { allowed: false, reason: null } },
    ...over,
  } as PullRequestStatus
}
const merge = (over: Partial<PullRequestStatus>) => buildLifecycle(request, status(over)).find((step) => step.id === 'merge')!

test.describe('Lifecycle merge step', () => {
  test('is ready only when GitHub reports the merge as clean @regression', async () => {
    expect(merge({}).summary).toBe('Ready to merge')
  })

  test('says a blocked merge is blocked even before GitHub is authorized @regression', async () => {
    const step = merge({ mergeState: 'blocked' })
    expect(step.summary).not.toBe('Ready to merge')
    expect(step.holding).toBeTruthy()
  })

  test('a cancelled required check holds the merge, an optional one does not @regression', async () => {
    const required = merge({ checks: [check('Unit tests', 'cancelled')], checksState: 'failure' })
    expect(required.summary).not.toBe('Ready to merge')
    expect(buildLifecycle(request, status({ checks: [check('Unit tests', 'cancelled')], checksState: 'failure' })).find((step) => step.id === 'checks')!.status).not.toBe('success')
    expect(merge({ checks: [check('Lint', 'cancelled', false)], checksState: 'success' }).summary).toBe('Ready to merge')
  })

  test('a branch that is behind its target holds the merge @regression', async () => {
    expect(merge({ mergeState: 'behind' }).summary).toContain('behind main')
  })

  test('uses the live draft flag, not the imported copy @regression', async () => {
    // The status poll says draft while the imported request still says it is not.
    const step = merge({ isDraft: true })
    expect(step.summary).not.toBe('Ready to merge')
    expect(step.holding).toContain('draft')
  })

  test('does not call a merge ready while GitHub is still checking mergeability @regression', async () => {
    const step = merge({ mergeable: 'unknown' })
    expect(step.summary).not.toBe('Ready to merge')
    expect(step.summary).toContain('Checking')
    expect(step.holding).toBeNull()
  })
})

test.describe('Pull request verdict', () => {
  const headline = (over: Partial<PullRequestStatus>) => verdict(status(over)).headline
  const failed = [check('Unit tests', 'failure')]
  const running = [check('Unit tests', 'in_progress'), check('Lint', 'queued')]
  const linked = (reason: string) => ({ githubLogin: 'sec-admin', actions: { merge: { allowed: false, reason }, close: { allowed: true, reason: null }, reopen: { allowed: false, reason: null } } })

  test('says the one thing that holds the pull request @regression', async () => {
    expect(headline({ checks: failed })).toBe('Unit tests failed')
    expect(headline({ checks: [check('Unit tests', 'cancelled')] })).toBe('Unit tests cancelled')
    expect(headline({ checks: running })).toBe('Waiting for 2 checks')
    // With an optional check also running, the count says which ones it means.
    expect(headline({ checks: [check('Unit tests', 'in_progress'), check('Preview', 'queued', false)] })).toBe('Waiting for 1 required check')
    expect(headline({ isDraft: true })).toBe('Still a draft')
    expect(headline({ mergeable: 'conflicting' })).toBe('Conflicts with main')
    expect(headline({ mergeState: 'behind' })).toBe('Behind main')
    expect(headline({ reviewDecision: 'review_required' })).toBe('Waiting for a review')
    expect(headline({ reviewDecision: 'changes_requested' })).toBe('Changes requested')
    expect(headline({ mergeState: 'blocked' })).toBe('Blocked by branch protection')
    expect(headline({ mergeable: 'unknown' })).toBe('Checking whether it can merge')
    expect(headline(linked('GitHub says no.'))).toBe('Not ready to merge')
    expect(headline({ state: 'merged' })).toBe('Merged')
    expect(headline({ state: 'closed' })).toBe('Closed without merging')
    expect(headline({})).toBe('Ready to merge')
  })

  test('a failed required check outranks a draft, and a draft outranks a running check @regression', async () => {
    expect(headline({ isDraft: true, checks: failed })).toBe('Unit tests failed')
    expect(headline({ isDraft: true, checks: running })).toBe('Still a draft')
  })

  test('a failing optional check does not hold the merge and is still mentioned @regression', async () => {
    const result = verdict(status({ mergeState: 'unstable', checks: [check('Lint', 'failure', false)] }))
    expect(result.headline).toBe('Ready to merge')
    expect(result.why).toContain('not required')
  })

  test('names a failed check once when several runs of it failed @regression', async () => {
    const twice = [check('Conventional Commits title', 'failure', false), check('Conventional Commits title', 'failure', false)]
    expect(describeChecks(status({ checks: twice })).summary).toBe('Conventional Commits title failed')
  })

  test('does not call skipped or neutral checks passed @regression', async () => {
    const why = (checks: PullRequestCheck[]) => verdict(status({ checks })).why
    expect(why([check('Docs', 'skipped', false), check('Preview', 'neutral', false)])).toBe('Checks were skipped or neutral, no conflicts.')
    expect(why([check('Unit tests', 'success'), check('Docs', 'skipped', false)])).toBe('Checks passed, 1 skipped or neutral, no conflicts.')
    const row = (checks: PullRequestCheck[]) => describeChecks(status({ checks })).summary
    expect(row([check('Docs', 'skipped', false)])).toBe('1 skipped or neutral')
    expect(row([check('Unit tests', 'success'), check('Docs', 'skipped', false)])).toBe('1 passed, 1 skipped or neutral')
  })

  test('goes by GitHub’s rollup when not every check is listed @regression', async () => {
    const listed = [check('Unit tests', 'success')]
    const truncated = (checksState: PullRequestStatus['checksState']) => status({ checks: listed, checksTruncated: true, checksState })
    expect(verdict(truncated('failure')).why).toBe('A check that is not required failed, no conflicts.')
    expect(verdict(truncated('pending')).why).toBe('Optional checks are still running, no conflicts.')
    expect(verdict(truncated('success')).why).toBe('Checks passed, no conflicts.')
    expect(describeChecks(truncated('failure'))).toMatchObject({ status: 'failure', summary: 'A check that is not listed failed', holding: null })
    expect(describeChecks(truncated('pending'))).toMatchObject({ status: 'in_progress', summary: 'Checks that are not listed are running', holding: null })
  })

  test('a failing rollup is not hidden by a check that is still running @regression', async () => {
    const truncated = (required: boolean) => status({ checks: [check('Preview', 'in_progress', required)], checksTruncated: true, checksState: 'failure' })
    expect(describeChecks(truncated(false))).toMatchObject({ status: 'failure', summary: 'A check that is not listed failed · 1 running', holding: null })
    expect(verdict(truncated(false)).why).toBe('A check that is not required failed, no conflicts.')
    // A required check still running keeps holding the merge.
    expect(describeChecks(truncated(true))).toMatchObject({ status: 'failure', holding: 'required checks are still running' })
    expect(verdict(truncated(true)).headline).toBe('Waiting for 1 check')
  })

  test('uses GitHub’s own reason once the account is authorized @regression', async () => {
    expect(verdict(status({ isDraft: true, ...linked('This is a draft.') })).why).toBe('This is a draft.')
  })
})
