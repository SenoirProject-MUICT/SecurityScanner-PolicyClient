import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'GitHub App health states are tested against mocked platform endpoints.')

test.describe('Administration: GitHub App health', () => {
  test('stays platform-scoped inside a workspace and never renders workspace installation actions @regression', async ({ page }) => {
    await fakePlatformAdmin(page)
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible()
    await expect(dialog.getByText('This workspace', { exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Continue on GitHub' })).toHaveCount(0)
    await expect(dialog.getByRole('link', { name: 'Open Repository' })).toHaveCount(0)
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

  test('a healthy app shows Connected with no Problem badge in the nav @regression', async ({ page }) => {
    await fakePlatformAdmin(page)
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible()
    await expect(settingsTabs(page).getByRole('tab', { name: /GitHub App/ })).not.toContainText('Problem')
  })

  test('not connected state shows plain state with Connect GitHub button @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      github: {
        connected: false,
        source: null,
        app: null,
        target: null,
        manageUrl: null,
        canReplace: false,
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { name: 'GitHub isn’t connected' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Connect GitHub' })).toBeVisible()
  })

  test('read error shows alert, a Try again button, and a Problem badge in the nav @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      github: { checkError: 'Could not check GitHub App health.' },
    })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Couldn’t reach GitHub')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(dialog.getByText('Zentra · Acme Security')).toBeVisible()
    await expect(settingsTabs(page).getByRole('tab', { name: /GitHub App/ })).toContainText('Problem')
  })
})
