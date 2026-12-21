import { expect, test } from '../support/fixtures'
import { arrive, bell, panel } from '../support/notifications'
import { openSecurityReviews } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s notifications.')

test('a notification about a review opens that review @regression', async ({ team }) => {
  const page = await openSecurityReviews(team)
  await arrive(page, { title: 'A scan needs your review', link: '/security-reviews/review-1', workspace: null })
  await page.reload()
  await bell(page).click()
  await panel(page).getByRole('link', { name: /A scan needs your review/ }).click()
  await expect(page).toHaveURL(/\/security-reviews\/review-1$/)
  await expect(page.getByRole('region', { name: 'Scanner evidence' })).toBeVisible()
})
