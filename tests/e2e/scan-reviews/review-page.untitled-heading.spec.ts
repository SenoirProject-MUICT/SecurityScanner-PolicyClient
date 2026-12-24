import { connectMockAccount } from '../support/disconnected-history'
import { expect, test } from '../support/fixtures'
import { reviewList } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'The reviews are kept in the mock store.')

const STORE_KEY = 'policy-desk.scan-reviews.v1'

test.describe('A review with no pull request title', () => {
  test('shows its number once in the heading @regression', async ({ team }) => {
    const page = await team.as('owner')
    await connectMockAccount(page, team)
    await page.goto(`/${team.workspaceId}/security-reviews`)
    await expect(reviewList(page)).toBeVisible()

    // Add a review for a pull request the mock account does not list, so it has no title to show.
    await page.evaluate(([key, workspaceId]) => {
      const store = JSON.parse(localStorage.getItem(key) ?? '{}')
      const sample = store.reviews[workspaceId][0]
      store.reviews[workspaceId].push({ ...sample, id: 'review-untitled', scan_run_id: 'scan-untitled', decision_scan_run_id: null, pr_number: 91, pr_title: null, assignee_id: null, suggested_severity: 'high', decision: null, severity: null, reason: null, risk_type_version: null, revision: 0, decided_by: null, decided_at: null, superseded_at: null })
      store.events['review-untitled'] = []
      localStorage.setItem(key, JSON.stringify(store))
    }, [STORE_KEY, team.workspaceId] as const)

    await page.goto(`/${team.workspaceId}/security-reviews/review-untitled`)

    await expect(page.getByRole('heading', { level: 1, name: 'Pull request #91', exact: true })).toBeVisible()
  })
})
