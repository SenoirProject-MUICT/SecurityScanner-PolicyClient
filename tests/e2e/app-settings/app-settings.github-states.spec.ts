import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { fakePlatformAdmin } from '../support/admin'
import { seedConfiguredGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The mock client provides the sample GitHub account.')

const github = (page: Page) => page.getByRole('region', { name: 'GitHub', exact: true })

test.describe('Workspace GitHub connection states', () => {
  test('shows Open GitHub App settings to a platform owner when no app is configured yet @smoke', async ({ page }) => {
    await fakePlatformAdmin(page, { isPlatformOwner: true, github: { connected: false, source: null, app: null, target: null, installation: null, manageUrl: null, canReplace: false, sync: null } })
    await openMockWorkspace(page, { path: '/workspace-management?section=integrations' })
    await expect(github(page).getByText('Not connected', { exact: true })).toBeVisible()

    await github(page).getByRole('button', { name: 'Open GitHub App settings', exact: true }).click()
    await expect(page).toHaveURL(/section=integrations&settings=admin-github|settings=admin-github/)
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { name: 'GitHub App', exact: true })).toBeVisible()
  })

  test('tells a non-platform workspace owner to ask the platform owner when no app is configured @regression', async ({ page }) => {
    await fakePlatformAdmin(page, { isPlatformOwner: false })
    await openMockWorkspace(page, { path: '/workspace-management?section=integrations' })
    await expect(github(page).getByText('Not connected', { exact: true })).toBeVisible()
    await expect(github(page).getByText('GitHub isn’t set up on this server yet. Ask the platform owner to connect a GitHub App in Administration first. Your policies work without it.')).toBeVisible()
    await expect(github(page).getByRole('button', { name: /Connect GitHub|Open GitHub App settings|Replace GitHub App|Start over/ })).toHaveCount(0)
  })

  test('shows Setup not finished when the app exists, connects this workspace, and hides platform replacement actions @smoke', async ({ page }) => {
    await seedConfiguredGithubApp(page, { login: 'acme-labs', type: 'organization' })
    await openMockWorkspace(page, { path: '/workspace-management?section=integrations' })
    const region = github(page)
    await expect(region.getByText('Setup not finished', { exact: true })).toBeVisible()
    await expect(region.getByText('acme-labs', { exact: true })).toBeVisible()
    await expect(region.getByText('Organization', { exact: true })).toBeVisible()
    await expect(region.getByText('Zentra (acme-labs)', { exact: true })).toBeVisible()
    await expect(region.getByText('Not linked yet', { exact: true })).toBeVisible()
    await expect(region.getByRole('button', { name: 'Continue on GitHub', exact: true })).toBeVisible()
    await expect(region.getByRole('button', { name: /Replace GitHub App|Start over/ })).toHaveCount(0)

    await region.getByRole('button', { name: 'Continue on GitHub', exact: true }).click()
    await expect(region.getByText('Connected', { exact: true })).toBeVisible()
    await expect(region.getByText('3 repositories linked', { exact: true })).toBeVisible()
    await expect(region.getByRole('link', { name: 'Open code review', exact: true })).toHaveAttribute('href', /\/repositories$/)
    const manage = region.getByRole('link', { name: 'Manage on GitHub, opens in a new tab', exact: true })
    await expect(manage).toHaveAttribute('href', /^https:\/\/github\.com\//)
    await expect(manage).toHaveAttribute('target', '_blank')
    await expect(manage).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(region.getByRole('button', { name: /Replace GitHub App/ })).toHaveCount(0)
  })

  test('blocks non-owner workspace members from opening Workspace Settings → Integrations @regression', async ({ team }) => {
    const member = await team.as('member')
    await member.goto(`/${team.workspaceId}/workspace-management?section=integrations`)
    await expect(member).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
    await expect(github(member)).toHaveCount(0)
  })

  test('keeps a GitHub return error for someone who can no longer open Integrations @regression', async ({ team }) => {
    const member = await team.as('member')
    await member.goto(`/${team.workspaceId}/workspace-management?section=integrations&github_app=error&reason=not_admin`)
    await expect(member).toHaveURL(/settings=about/)
    await expect(member.getByRole('dialog').filter({ hasText: 'GitHub didn’t finish' })).toBeVisible()
  })
})
