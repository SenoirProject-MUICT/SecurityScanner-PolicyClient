import { expect, test } from '../support/fixtures'
import { arrive, bell, panel } from '../support/notifications'
import { openSecurityReviews } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s notifications.')

test('a review assignment notification opens that review (by data.review_id, not its stored link) @regression', async ({ team }) => {
  const page = await openSecurityReviews(team)
  await arrive(page, { title: 'A security review was assigned to you', type: 'workspace.scan_review_assigned', link: `/${team.workspaceId}`, data: { review_id: 'review-1' }, workspace: null })
  await page.reload()
  await bell(page).click()
  await panel(page).getByRole('link', { name: /A security review was assigned to you/ }).click()
  await expect(page).toHaveURL(/\/security-reviews\/review-1$/)
  await expect(page.getByRole('region', { name: 'Scanner evidence' })).toBeVisible()
})
