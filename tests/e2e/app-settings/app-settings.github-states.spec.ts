import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { connectDialog, connectGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'The mock client provides the sample GitHub account.')

const github = (page: Page) => page.getByRole('region', { name: 'GitHub' })

test.describe('App settings GitHub connection states', () => {
  test('shows Not connected and connects through the dialog for an admin @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '/app-settings' })
    const region = github(page)

    await expect(region.getByText('Not connected', { exact: true })).toBeVisible()
    await expect(region.getByText('Connect a GitHub account or organization so Zentra can review its pull requests against your policies. Your policies work without it.')).toBeVisible()

    await connectGithubApp(page, { organization: 'acme-labs' })
    await connectDialog(page).getByRole('button', { name: 'Done' }).click()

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
    await connectGithubApp(page)
    await connectDialog(page).getByRole('button', { name: 'Done' }).click()
    await expect(github(page).getByText('Connected', { exact: true })).toBeVisible()

    await team.as('member')
    await page.goto(`/${team.workspaceId}/app-settings`)
    const region = github(page)
    await expect(region.getByText('Connected', { exact: true })).toBeVisible()
    await expect(region.getByRole('link', { name: 'Manage on GitHub, opens in a new tab' })).toHaveCount(0)
    await expect(region.getByRole('link', { name: 'Open code review', exact: true })).toBeVisible()
  })

  test('shows Setup not finished when the app exists but this workspace is not linked @regression', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('policy-desk.github-app.v1', JSON.stringify({ appName: 'Zentra (acme-labs)', appSlug: 'zentra-acme-labs', appUrl: 'https://github.com/apps/zentra-acme-labs', target: { type: 'organization', login: 'acme-labs' }, connectedAt: new Date().toISOString(), workspaceId: 'someone-elses' }))
    })
    await openMockWorkspace(page, { path: '/app-settings' })
    const region = github(page)

    await expect(region.getByText('Setup not finished', { exact: true })).toBeVisible()
    await expect(region.getByText('acme-labs', { exact: true })).toBeVisible()
    await expect(region.getByRole('button', { name: 'Continue on GitHub', exact: true })).toBeVisible()
    // The app belongs to another workspace, so this owner may not replace it.
    await expect(region.getByRole('button', { name: /Replace GitHub App|Start over/ })).toHaveCount(0)
    await expect(region.getByText('Only an owner of the workspace that connected this app can replace it.')).toBeVisible()
  })
})
