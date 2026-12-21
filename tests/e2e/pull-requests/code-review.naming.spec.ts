import { expect, test } from '../support/fixtures'
import { connectWorkspaceGithub, seedConfiguredGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { navLink } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample GitHub account.')

test.describe('Repository naming', () => {
  test('is called Repository from the pull request list down to a pull request @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await navLink(page, 'Repository').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Repository' })).toBeVisible()

    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await page.getByRole('tab', { name: /^Repositories\b/ }).click()
    await page.getByRole('region', { name: 'Repositories' }).getByRole('link').first().click()
    await expect(page.getByRole('navigation', { name: 'breadcrumb' })).toContainText(/\w/)
    await expect(navLink(page, 'Repository')).toHaveAttribute('aria-current', 'page')

    await page.getByRole('region', { name: 'Review queue' }).getByRole('link').first().click()
    await expect(page.getByRole('region', { name: 'Description' })).toBeVisible()
    await expect(navLink(page, 'Repository')).toHaveAttribute('aria-current', 'page')
  })

  test('keeps the old /repositories address working @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '/repositories' })
    await expect(page.getByRole('heading', { level: 1, name: 'Repository' })).toBeVisible()
  })

  test('uses the same name in Workspace Settings → Integrations @regression', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await openMockWorkspace(page, { path: '/workspace-management?section=integrations' })
    await expect(page.getByRole('heading', { level: 1, name: 'Integrations', exact: true })).toBeVisible()
    await connectWorkspaceGithub(page)
    await page.getByRole('link', { name: 'Open Repository' }).click()
    await expect(page).toHaveURL(/\/repositories$/)
  })
})
