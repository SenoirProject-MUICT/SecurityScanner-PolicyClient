import type { Page } from '@playwright/test'
import { fakePlatformAdmin } from '../support/admin'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { menuItem, quickSettingsButton, quickSettingsMenu, workspaceMenuButton } from '../support/sidebar'
import { settingsDialog, settingsTab } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay on All workspaces', () => {
  test('the gear opens it on the workspace list and ?settings=about opens About @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await page.goto('/')
    await quickSettingsButton(page).click()
    await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(settingsDialog(page)).toBeVisible()
    await expect(page).toHaveURL(/\/\?settings=account$/)

    await page.goto('/?settings=about')
    await expect(settingsTab(page, 'About')).toHaveAttribute('aria-selected', 'true')
  })
})

// Mock workspace GitHub queries use storage, not HTTP. Observe both kinds of reads so the
// test catches a workspace query even if it never renders a visible card.
async function trackWorkspaceGithubReads(page: Page) {
  const httpReads: string[] = []
  page.on('request', (request) => {
    const { pathname, searchParams } = new URL(request.url())
    if (searchParams.has('workspace_id') && /\/(?:integrations\/github|repository-connections)(?:\/|$)/.test(pathname)) httpReads.push(pathname)
  })
  await page.addInitScript(() => {
    const getItem = Storage.prototype.getItem
    Storage.prototype.getItem = function (key) {
      if (this === localStorage && ['policy-desk.repositories.v2', 'policy-desk.github-app.v1'].includes(key)) {
        sessionStorage.setItem('e2e-workspace-github-read', key)
      }
      return getItem.call(this, key)
    }
  })
  return {
    async reset() {
      httpReads.length = 0
      await page.evaluate(() => sessionStorage.removeItem('e2e-workspace-github-read'))
    },
    async expectNone() {
      expect(httpReads).toEqual([])
      expect(await page.evaluate(() => sessionStorage.getItem('e2e-workspace-github-read'))).toBeNull()
    },
  }
}

test.describe('Installation settings without an active workspace', () => {
  for (const context of ['workspace picker', 'zero-workspace onboarding'] as const) {
    for (const isPlatformOwner of [true, false]) {
      test(`${isPlatformOwner ? 'platform owner' : 'regular user'} in ${context} has only settings available without a workspace @regression`, async ({ page }) => {
        const workspaceReads = await trackWorkspaceGithubReads(page)
        await fakePlatformAdmin(page, { isPlatformOwner })

        if (context === 'workspace picker') {
          // Leave in the same SPA session: the store can still remember the just-used selection.
          await openMockWorkspace(page)
          await workspaceMenuButton(page).click()
          await menuItem(page, 'All workspaces').click()
          await expect(page.getByRole('heading', { level: 1, name: 'Workspaces', exact: true })).toBeVisible()
          await workspaceReads.reset()
          await quickSettingsButton(page).click()
          await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
        } else {
          await page.addInitScript(() => {
            localStorage.setItem('policy-desk.mock-auth.v1', JSON.stringify({ id: 'no-workspace-user', name: 'Alex Morgan', email: 'alex@example.com' }))
            localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify({ workspaces: [], members: [], joinCodes: [] }))
          })
          await page.goto('/')
          await expect(page.getByRole('heading', { level: 1, name: 'Set up your workspace' })).toBeVisible()
          // This page has no gear; signed-in Settings deep links are supported.
          await page.goto('/?settings=about')
        }

        const dialog = settingsDialog(page)
        const search = dialog.getByRole('combobox', { name: 'Search settings' })
        await expect(dialog).toBeVisible()
        await settingsTab(page, 'About').click()
        await expect(dialog.getByRole('heading', { name: 'About', exact: true })).toBeVisible()
        await expect(settingsTab(page, 'GitHub connection')).toHaveCount(0)
        await search.fill('workspace installation')
        await expect(dialog.getByRole('option')).toHaveCount(0)
        await expect(dialog.getByText(/No settings match/).last()).toBeVisible()
        await search.clear()

        if (isPlatformOwner) {
          await dialog.getByRole('tab', { name: /^GitHub App/ }).click()
          await expect(dialog.getByRole('heading', { name: 'GitHub App', exact: true })).toBeVisible()
          await expect(dialog.getByRole('link', { name: 'Manage on GitHub', exact: true })).toBeVisible()
          await expect(dialog.getByText('This workspace', { exact: true })).toHaveCount(0)
          await expect(dialog.getByRole('link', { name: 'Open code review' })).toHaveCount(0)
          await expect(dialog.getByRole('button', { name: 'Continue on GitHub' })).toHaveCount(0)

          await dialog.getByRole('tab', { name: /^App update/ }).click()
          await expect(dialog.getByRole('heading', { name: 'App update', exact: true })).toBeVisible()
          await expect(dialog.getByRole('button', { name: 'Check now' })).toBeVisible()
          await settingsTab(page, 'Server').click()
          await expect(dialog.getByRole('heading', { name: 'Server', exact: true })).toBeVisible()
          await expect(dialog.getByText('API address', { exact: true })).toBeVisible()
        } else {
          await expect(dialog.getByRole('tab', { name: /^(GitHub App|App update|Server)/ })).toHaveCount(0)
          await page.goto('/?settings=github')
          await expect(page).toHaveURL(/\/\?settings=account$/)
          await expect(dialog.getByRole('heading', { name: 'Account', exact: true })).toBeVisible()
        }
        await workspaceReads.expectNone()
      })
    }
  }
})
