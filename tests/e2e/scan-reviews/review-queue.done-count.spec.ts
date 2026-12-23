import { expect, test } from '../support/fixtures'
import { openSecurityReviews, reviewList } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample reviews.')

test.describe('Security reviews: the Done tab count', () => {
  test('shows the number of finished reviews before the tab is opened @regression', async ({ team }) => {
    const page = await openSecurityReviews(team)
    const done = page.getByRole('tab', { name: /^Done/ })

    await expect(done).toHaveText('Done2')
    await done.click()
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(2)
    await expect(done).toHaveText('Done2')
  })

  test('shows no number, not 0, while the count loads @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, (target) => target.addInitScript(() => sessionStorage.setItem('mock-delay:scan-review-counts', '600000')))

    await expect(page.getByRole('tab', { name: /^All open/ })).toContainText('3')
    await expect(page.getByRole('tab', { name: /^Done/ })).toHaveText('Done')
  })
})
