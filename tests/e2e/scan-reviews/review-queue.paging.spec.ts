import { expect, test } from '../support/fixtures'
import { openSecurityReviews, reviewList, withPageLimit, withPageSize } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample reviews.')

test.describe('Security reviews beyond the first page', () => {
  test('an older assigned review still shows under Assigned to me, and counts cover every page @regression', async ({ team }) => {
    // One review per page: the oldest open review is on the third page.
    const page = await openSecurityReviews(team, 'owner', undefined, withPageSize(1))
    await page.getByRole('tab', { name: /^All open/ }).click()
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(3)
    await expect(page.getByRole('tab', { name: /^All open/ })).toContainText('3')

    // Take the oldest one (last in the list); it was behind two pages.
    await reviewList(page).getByRole('button', { name: /^Take / }).last().click()
    await page.getByRole('tab', { name: /^Assigned to me/ }).click()
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(2)
    await expect(page.getByRole('tab', { name: /^Assigned to me/ })).toContainText('2')

    await page.getByRole('tab', { name: /^All open/ }).click()
    await expect(page.getByRole('group', { name: 'Open per reviewer' })).toContainText('(you) 2')
  })

  test('says so when older reviews could not be loaded instead of presenting a partial list as everything @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, withPageLimit(1, 2))
    await page.getByRole('tab', { name: /^All open/ }).click()
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(2)
    await expect(page.getByRole('status').filter({ hasText: 'Showing the newest 2 reviews' })).toBeVisible()
  })
})
