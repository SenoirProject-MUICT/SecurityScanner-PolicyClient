import { buildLifecycle } from '../../../apps/client/src/libs/repositories/lifecycle'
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
