import { expect, test } from '../support/fixtures'
import { openPull } from '../support/mock-pull'

test.describe('Pull request breadcrumb', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('reads workspace, repository name, pull request @smoke', async ({ page, team }) => {
    await team.as('admin')
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await page.getByRole('link').filter({ hasText: 'payments-api' }).click()
    await page.getByRole('link').filter({ hasText: 'Add per-customer rate limiting' }).click()
    await expect(page.getByRole('heading', { level: 1, name: /Add per-customer rate limiting/ })).toBeVisible()

    const trail = page.getByRole('navigation', { name: 'breadcrumb' })
    await expect(trail.getByRole('link', { name: 'payments-api' })).toHaveAttribute('href', /\/repositories\/[^/]+$/)
    await expect(trail.getByRole('listitem').last()).toHaveText('Add per-customer rate limiting to the charge endpoint')
    await expect(trail).not.toContainText('acme')
  })

  test('shows the repository name beside a phone-sized trail @mobile', async ({ page, team }) => {
    await team.as('admin')
    await openPull(page, team.workspaceId)
    const trail = page.getByRole('navigation', { name: 'breadcrumb' })
    await expect(trail.getByRole('listitem').last()).toContainText('Rotate staging database credentials')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
