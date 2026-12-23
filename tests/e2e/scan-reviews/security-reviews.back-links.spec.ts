import { expect, test } from '../support/fixtures'
import { openSecurityReviews } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample data.')

test.describe('Security reviews links stay in the workspace', () => {
  test('the Risk types breadcrumb and Back to reviews keep the workspace @regression', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await page.goto(`/${team.workspaceId}/security-reviews/risk-types`)

    const crumb = page.getByRole('navigation', { name: 'breadcrumb' }).getByRole('link', { name: 'Security reviews' })
    await expect(crumb).toHaveAttribute('href', `/${team.workspaceId}/security-reviews`)

    const back = page.getByRole('link', { name: 'Back to reviews' })
    await expect(back).toHaveAttribute('href', `/${team.workspaceId}/security-reviews`)
    await back.click()
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/security-reviews$`))
  })

  test('Back from a review that is not found stays in the workspace @regression', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await page.goto(`/${team.workspaceId}/security-reviews/review-that-does-not-exist`)

    await expect(page.getByRole('heading', { name: 'This review isn’t available' })).toBeVisible()
    // StateView's primary action is an <a href> rendered through base-ui Button, which reports role="button".
    const back = page.getByRole('button', { name: 'Back to Security reviews' })
    await expect(back).toHaveAttribute('href', `/${team.workspaceId}/security-reviews`)
    await back.click()
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/security-reviews$`))
  })
})
