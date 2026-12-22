import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { navLink } from '../support/sidebar'
import { openSecurityReviews, reviewList } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample reviews.')

test.describe('Security reviews queue', () => {
  test('lists my reviews first, then all open and done @smoke', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await expect(page.getByRole('heading', { level: 1, name: 'Security reviews' })).toBeVisible()
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(1)
    await page.getByRole('tab', { name: /^All open/ }).click()
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(3)
    await expect(page.getByRole('group', { name: 'Open per reviewer' })).toBeVisible()
    await page.getByRole('tab', { name: /^Done/ }).click()
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(2)
    await expect(reviewList(page)).toContainText('Risky')
    await expect(reviewList(page)).toContainText('Safe')
  })

  test('takes an unassigned review and it moves to my list @regression', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await page.getByRole('tab', { name: /^All open/ }).click()
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(3)
    await reviewList(page).getByRole('button', { name: /^Take / }).first().click()
    await page.getByRole('tab', { name: /^Assigned to me/ }).click()
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(2)
  })

  test('the filter sheet is styled when Security reviews is the first page loaded @regression', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await page.getByRole('button', { name: /^Filter/ }).click()
    const options = page.getByRole('dialog', { name: 'Filter', exact: true }).getByRole('radiogroup', { name: 'Highest finding' })
    await expect(options).toHaveCSS('flex-direction', 'column')
    await expect(options.getByRole('radio', { name: 'High' })).toHaveCSS('display', 'flex')
  })

  test('filters in a sheet and shows the applied filter above the list @regression', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await page.getByRole('tab', { name: /^All open/ }).click()
    await page.getByRole('button', { name: /^Filter/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Filter', exact: true })
    await sheet.getByRole('radiogroup', { name: 'Highest finding' }).getByRole('radio', { name: 'High' }).click()
    await sheet.getByRole('button', { name: /^Show \d+ review/ }).click()
    await expect(page.getByRole('group', { name: 'Applied filters' })).toContainText('Highest finding high')
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(1)
    await page.getByRole('button', { name: 'Remove filter: Highest finding high' }).click()
    await expect(reviewList(page).getByRole('listitem')).toHaveCount(3)
  })

  test('shows a centred empty state when nothing is assigned and GitHub is not connected @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(`/${team.workspaceId}/security-reviews`)
    await expect(page.getByRole('heading', { name: 'Nothing is waiting for you' })).toBeVisible()
    await page.getByRole('button', { name: 'See all open reviews' }).click()
    await expect(page.getByRole('heading', { name: 'No reviews are open' })).toBeVisible()
  })

  test('fits a phone and opens the filter as a bottom sheet @mobile', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', { width: 390, height: 800 })
    await expect(reviewList(page).getByRole('listitem').first()).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await expect(page.getByRole('button', { name: /^Filter/ })).toBeInViewport({ ratio: 1 })
    const done = await page.getByRole('tab', { name: /^Done/ }).boundingBox()
    const filter = await page.getByRole('button', { name: /^Filter/ }).boundingBox()
    expect(done!.x + done!.width, 'the Filter button does not cover the last tab').toBeLessThanOrEqual(filter!.x)
    await page.getByRole('button', { name: /^Filter/ }).click()
    await expect(page.getByRole('dialog', { name: 'Filter', exact: true })).toBeVisible()
  })

  test('is listed for security admins but hidden from reviewers @regression', async ({ team }) => {
    const admin = await team.as('security_admin')
    await admin.goto(`/${team.workspaceId}/`)
    await expect(navLink(admin, 'Security reviews')).toBeVisible()
    const reviewer = await team.as('reviewer')
    await reviewer.goto(`/${team.workspaceId}/`)
    await expect(navLink(reviewer, 'Repository')).toBeVisible()
    await expect(navLink(reviewer, 'Security reviews')).toHaveCount(0)
    await reviewer.goto(`/${team.workspaceId}/security-reviews`)
    await expect(reviewer.getByRole('heading', { name: 'Security reviews', level: 1 })).toHaveCount(0)
  })
})
