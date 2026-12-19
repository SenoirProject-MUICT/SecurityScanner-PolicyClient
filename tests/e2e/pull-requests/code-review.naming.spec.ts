import { expect, test } from '../support/fixtures'
import { connectDialog, connectGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { navLink } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample GitHub account.')

test.describe('Code review naming', () => {
  test('is called Code review from the repository list down to a pull request @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await navLink(page, 'Code review').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Code review' })).toBeVisible()

    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await page.getByRole('region', { name: 'Repositories' }).getByRole('link').first().click()
    await expect(page.getByRole('navigation', { name: 'breadcrumb' })).toContainText(/\w/)
    await expect(navLink(page, 'Code review')).toHaveAttribute('aria-current', 'page')

    await page.getByRole('region', { name: 'Review queue' }).getByRole('link').first().click()
    await expect(page.getByRole('region', { name: 'Description' })).toBeVisible()
    await expect(navLink(page, 'Code review')).toHaveAttribute('aria-current', 'page')
  })

  test('keeps the old /repositories address working @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '/repositories' })
    await expect(page.getByRole('heading', { level: 1, name: 'Code review' })).toBeVisible()
  })

  test('uses the same name in GitHub connection settings @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=github', shell: false })
    await expect(page.getByRole('heading', { name: 'GitHub connection', exact: true })).toBeVisible()
    await connectGithubApp(page)
    await connectDialog(page).getByRole('button', { name: 'Done' }).click()
    await page.getByRole('link', { name: 'Open code review' }).click()
    await expect(page).toHaveURL(/\/repositories$/)
  })
})
