import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'GitHub App health states are tested against mocked platform endpoints.')

test.describe('Administration: GitHub App health', () => {
  test('links a workspace from the GitHub App section and opens its Code review @regression', async ({ page }) => {
    await fakePlatformAdmin(page, { github: { installation: null } })
    const { workspaceId } = await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByText('App created · installation pending')).toBeVisible()
    await dialog.getByRole('button', { name: 'Continue on GitHub' }).click()
    await expect(dialog.getByText('3 repositories linked', { exact: true })).toBeVisible()
    await dialog.getByRole('link', { name: 'Open code review' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/repositories$`))
  })

  test('a platform callback returns to GitHub App settings without needing a workspace @regression', async ({ page }) => {
    await fakePlatformAdmin(page)
    await openMockWorkspace(page)
    await page.goto('/setup/github?result=cancelled')
    await expect(page).toHaveURL(/\/\?settings=admin-github&github-result=cancelled$/)
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('status').filter({ hasText: 'You cancelled on GitHub.' })).toBeVisible()
    await expect(dialog.getByText('This workspace', { exact: true })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Dismiss' }).click()
    await expect(page).toHaveURL(/\/\?settings=admin-github$/)
    await expect(dialog.getByRole('heading', { name: 'GitHub App', exact: true })).toBeVisible()
  })

  test('connected with problems shows failing count, problem heading, external link, and Problem in nav @regression', async ({ page }) => {
    await fakePlatformAdmin(page)
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    await expect(settingsTabs(page).getByRole('tab', { name: /GitHub App/ })).toContainText('Problem')
    await expect(dialog.getByRole('heading', { level: 2, name: 'GitHub App' })).toBeVisible()
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible()
    await expect(dialog.getByText('2 failing')).toBeVisible()
    await expect(dialog.getByRole('heading', { name: 'Lost permission · 2 repositories' })).toBeVisible()

    const reviewLink = dialog.getByRole('link', { name: /Review repository access on GitHub/ })
    await expect(reviewLink).toHaveAttribute('target', '_blank')
    await expect(reviewLink).toHaveAttribute('rel', /noopener/)
  })

  test('suspended state shows warning copy and Open on GitHub link @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      github: {
        installation: 'suspended',
        sync: { lastSuccessAt: null, lastAttemptAt: null, total: 5, healthy: 0, failing: 0, problems: [] },
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    await expect(settingsTabs(page).getByRole('tab', { name: /GitHub App/ })).toContainText('Problem')
    await expect(dialog.getByText('Suspended on GitHub')).toBeVisible()
    await expect(dialog.getByRole('link', { name: /Open on GitHub/ })).toHaveAttribute('target', '_blank')
  })

  test('uninstalled state shows removed copy and Install again link @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      github: {
        installation: 'uninstalled',
        sync: { lastSuccessAt: null, lastAttemptAt: null, total: 5, healthy: 0, failing: 0, problems: [] },
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Removed from acme-security')).toBeVisible()
    await expect(dialog.getByRole('link', { name: /Install again on GitHub/ })).toHaveAttribute('target', '_blank')
  })

  test('not connected state shows plain state with Connect GitHub button @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      github: {
        connected: false,
        source: null,
        app: null,
        target: null,
        installation: null,
        manageUrl: null,
        canReplace: false,
        sync: { lastSuccessAt: null, lastAttemptAt: null, total: 0, healthy: 0, failing: 0, problems: [] },
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { name: 'GitHub isn’t connected' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Connect GitHub' })).toBeVisible()
  })

  test('read error shows alert, Try again button, and handles null sync health gracefully @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      github: { checkError: 'Could not check GitHub App health.', sync: null },
    })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Couldn’t reach GitHub')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(dialog.getByText('Zentra · Acme Security')).toBeVisible()
    await expect(dialog.getByText('Sync health isn’t available right now.')).toBeVisible()
  })
})
