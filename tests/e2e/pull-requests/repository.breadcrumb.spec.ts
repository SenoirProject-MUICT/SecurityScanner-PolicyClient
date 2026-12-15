import { connectGithub, openRepository } from '../support/code-review'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample GitHub account.')

test.describe('Repository page header', () => {
  test('names the repository in the breadcrumb and has no back link @smoke', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'payments-api')
    const crumbs = page.getByRole('navigation', { name: 'breadcrumb' })

    await expect(crumbs).toContainText('E2E workspace')
    await expect(crumbs.getByText('payments-api')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('main').getByRole('link', { name: 'Code review' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Open acme-labs/payments-api on GitHub' })).toBeVisible()

    await page.getByRole('link', { name: 'Code review' }).first().click()
    await expect(crumbs).not.toContainText('payments-api')
  })
})
