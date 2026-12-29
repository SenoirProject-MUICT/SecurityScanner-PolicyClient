import type { Page } from '@playwright/test'
import { fakePlatformAdmin } from '../support/admin'
import { expect, test } from '../support/fixtures'
import { seedConfiguredGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog } from '../support/settings-overlay'
import { createOwner, enterSetupCode, finishRegistrationAndSkipEmail, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'The mock client can hold a single request back.')

/** Keeps one named mock request unanswered long enough to look at the screen before it. */
const holdBack = (page: Page, name: string) => page.addInitScript((key) => sessionStorage.setItem(`mock-delay:${key}`, '4000'), name)

test.describe('Coming back from GitHub', () => {
  test('the setup wizard never shows the form while it is still finding out @regression @a11y', async ({ page }) => {
    await openSetup(page)
    await enterSetupCode(page)
    await createOwner(page)
    await finishRegistrationAndSkipEmail(page)
    await page.getByRole('button', { name: 'Continue to GitHub' }).click()
    await expect(heading(page, 'GitHub is connected')).toBeVisible()
    await holdBack(page, 'github-status')

    await page.goto('/setup/github?result=connected')

    await expect(heading(page, 'Finishing the connection…')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Continue to GitHub' })).toHaveCount(0)
    await expect(page.locator('h1')).toHaveCount(1)
    await expect(heading(page, 'GitHub is connected')).toBeVisible()
  })

  test('the setup wizard offers another check, not the form, when the status still says no @regression', async ({ page }) => {
    await openSetup(page)
    await enterSetupCode(page)
    await createOwner(page)
    await finishRegistrationAndSkipEmail(page)
    await expect(heading(page, 'Connect GitHub')).toBeVisible()

    await page.goto('/setup/github?result=connected')

    await expect(heading(page, 'Finishing the connection…')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Check again' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Continue to GitHub' })).toHaveCount(0)
  })

  test('the platform page shows finishing, never not connected, until the status is known @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    await seedConfiguredGithubApp(page)
    await holdBack(page, 'platform-github')

    await openMockWorkspace(page, { path: '?settings=admin-github&github-result=connected', shell: false })
    const dialog = settingsDialog(page)

    await expect(dialog.getByText('Finishing the connection…')).toBeVisible()
    await expect(dialog.getByText('GitHub isn’t connected')).toHaveCount(0)
    await expect(dialog.getByText('GitHub App connected.')).toHaveCount(0)
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible()
    await expect(dialog.getByText('GitHub App connected.')).toBeVisible()
  })

  test('the platform page does not claim failure when the first answer is stale @regression', async ({ page }) => {
    let answers = 0
    await fakePlatformAdmin(page, {
      github: () => {
        answers += 1
        const connected = answers > 1
        return { body: { connected, source: connected ? 'in_app' : null, app: connected ? { name: 'Zentra', slug: 'zentra', url: 'https://github.com/apps/zentra', createdAt: null } : null, target: null, manageUrl: null, canReplace: connected, checkError: null, checkedAt: '2026-12-22T00:00:00Z' } }
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-github&github-result=connected', shell: false })
    const dialog = settingsDialog(page)

    await expect(dialog.getByText('Finishing the connection…')).toBeVisible()
    await expect(dialog.getByText('GitHub isn’t connected')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Check again' }).click()
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible()
  })

  test('a workspace shows the connected page’s shape while the account is linked, then the imports @regression @mobile @a11y', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await holdBack(page, 'link-installation')

    await openMockWorkspace(page, { path: '/repositories?github=confirm&token=mock-choose&installation=2002', shell: false })

    await expect(page.getByRole('status').filter({ hasText: 'Finishing the connection with GitHub…' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Connect GitHub' })).toHaveCount(0)
    await expect(page.getByRole('status').filter({ hasText: /Importing pull requests from \d+ repositories/ })).toBeVisible()
    await expect(page.getByText('GitHub connected', { exact: true })).toHaveCount(0)
  })
})
