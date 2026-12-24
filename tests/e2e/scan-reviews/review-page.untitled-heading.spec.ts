import type { Page } from '@playwright/test'
import { connectMockAccount } from '../support/disconnected-history'
import { expect, test, type Team } from '../support/fixtures'
import { reviewList } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'The reviews are kept in the mock store.')

const STORE_KEY = 'policy-desk.scan-reviews.v1'

/** Adds an open review for pull request #91, which the mock account does not list, so it has no title. */
async function openUntitledReview(team: Team) {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  await page.goto(`/${team.workspaceId}/security-reviews`)
  await expect(reviewList(page)).toBeVisible()
  await page.evaluate(([key, workspaceId]) => {
    const store = JSON.parse(localStorage.getItem(key) ?? '{}')
    const sample = store.reviews[workspaceId][0]
    store.reviews[workspaceId].push({ ...sample, id: 'review-untitled', scan_run_id: 'scan-untitled', decision_scan_run_id: null, pr_number: 91, pr_title: null, assignee_id: null, suggested_severity: 'high', decision: null, severity: null, reason: null, risk_type_version: null, revision: 0, decided_by: null, decided_at: null, superseded_at: null })
    store.events['review-untitled'] = []
    localStorage.setItem(key, JSON.stringify(store))
  }, [STORE_KEY, team.workspaceId] as const)
  // The queue was already loaded before the review was added, so load it again.
  await page.goto(`/${team.workspaceId}/security-reviews`)
  await expect(reviewList(page)).toBeVisible()
  return page
}

test.describe('A review with no pull request title', () => {
  test('shows its number once in the heading @regression', async ({ team }) => {
    const page = await openUntitledReview(team)

    await page.goto(`/${team.workspaceId}/security-reviews/review-untitled`)

    await expect(page.getByRole('heading', { level: 1, name: 'Pull request #91', exact: true })).toBeVisible()
  })

  test('names its number on the Take button in the queue @regression', async ({ team }) => {
    const page = await openUntitledReview(team)
    await page.getByRole('tab', { name: /All open/ }).click()

    await expect(queueRow(page, 'Pull request #91').getByRole('button', { name: 'Take Pull request #91', exact: true })).toBeVisible()
  })
})

function queueRow(page: Page, text: string) {
  return reviewList(page).getByRole('listitem').filter({ hasText: text })
}
