import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'The mock client provides the sample GitHub account.')

const github = (page: Page) => page.getByRole('region', { name: 'GitHub' })

test.describe('App settings GitHub connection states', () => {
  test('shows Not connected and connects through the existing action for an admin @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '/app-settings' })
    const region = github(page)

    await expect(region.getByText('Not connected', { exact: true })).toBeVisible()
    await expect(region.getByText('Connect a GitHub account or organization so Zentra can review its pull requests against your policies. Your policies work without it.')).toBeVisible()

    const connect = region.getByRole('button', { name: 'Connect GitHub', exact: true })
    await expect(connect).toBeVisible()
    await connect.click()

    await expect(toast(page, 'GitHub connected')).toBeVisible()
    await expect(region.getByText('Connected', { exact: true })).toBeVisible()
    await expect(region.getByText('acme-labs', { exact: true })).toBeVisible()
    await expect(region.getByText('Organization', { exact: true })).toBeVisible()
    await expect(region.getByText('GitHub App', { exact: true })).toBeVisible()
    await expect(region.getByText('Zentra (acme-labs)', { exact: true })).toBeVisible()
    await expect(region.getByText('This workspace', { exact: true })).toBeVisible()
    await expect(region.getByText('3 repositories linked', { exact: true })).toBeVisible()

    const codeReview = region.getByRole('link', { name: 'Open code review', exact: true })
    await expect(codeReview).toHaveAttribute('href', /\/repositories$/)

    const manage = region.getByRole('link', { name: 'Manage on GitHub, opens in a new tab', exact: true })
    await expect(manage).toHaveAttribute('href', 'https://github.com/organizations/acme-labs/settings/installations/48213907')
    await expect(manage).toHaveAttribute('target', '_blank')
    await expect(manage).toHaveAttribute('rel', 'noopener noreferrer')
  })

  test('shows read-only status to a member who cannot connect GitHub @regression', async ({ page, team }) => {
    await team.as('member')
    await page.goto(`/${team.workspaceId}/app-settings`)
    const region = github(page)

    await expect(region.getByText('Not connected', { exact: true })).toBeVisible()
    await expect(region.getByText('Ask the workspace owner to connect GitHub. Your policies work without it.')).toBeVisible()
    await expect(region.getByRole('button', { name: /Connect GitHub|Try again/ })).toHaveCount(0)
  })

  test('hides Manage on GitHub from a member while showing the connection @regression', async ({ page, team }) => {
    await team.as('admin')
    await page.goto(`/${team.workspaceId}/app-settings`)
    await github(page).getByRole('button', { name: 'Connect GitHub', exact: true }).click()
    await expect(github(page).getByText('Connected', { exact: true })).toBeVisible()

    await team.as('member')
    await page.goto(`/${team.workspaceId}/app-settings`)
    const region = github(page)
    await expect(region.getByText('Connected', { exact: true })).toBeVisible()
    await expect(region.getByRole('link', { name: 'Manage on GitHub, opens in a new tab' })).toHaveCount(0)
    await expect(region.getByRole('link', { name: 'Open code review', exact: true })).toBeVisible()
  })

  test('shows the reason alert for a failed return, dismisses it and clears the query @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '/app-settings?github=error&reason=cancelled' })
    const region = github(page)
    const alert = region.getByRole('alert')

    await expect(alert).toContainText('Could not connect GitHub')
    await expect(alert).toContainText('You cancelled on GitHub, so nothing was connected.')
    await expect(region.getByRole('button', { name: 'Try again', exact: true })).toBeVisible()

    await alert.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await expect(alert).toHaveCount(0)
    await expect(page).not.toHaveURL(/[?&]github=/)
    await expect(region.getByRole('button', { name: 'Connect GitHub', exact: true })).toBeVisible()
  })
})
