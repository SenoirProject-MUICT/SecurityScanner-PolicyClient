import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { profileMenuButton, sidebarToggle, workspaceMenuButton } from '../support/sidebar'
import type { Page } from '@playwright/test'

test.skip(({ mode }) => mode !== 'mock', 'The version label does not depend on the API; these run against the mock client.')

// "v1.2.0" on a release commit, "dev (abc1234)" anywhere else.
const label = /^(v\d+\.\d+\.\d+|dev \([0-9a-f]{7,}\))$/
const whatsNew = (page: Page) => page.getByRole('menuitem', { name: /What’s new/ })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'What’s new' })

test.describe('Version in the workspace menu', () => {
  test('shows the running version and opens what’s new @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await workspaceMenuButton(page).click()
    await expect(whatsNew(page).locator('.shell-menu-end')).toHaveText(label)
    await whatsNew(page).click()
    await expect(dialog(page)).toContainText('You are using')
    await expect(dialog(page)).toContainText('Release notes are not available here.')
  })

  test('opens what’s new from the keyboard @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await workspaceMenuButton(page).focus()
    await page.keyboard.press('Enter')
    // The header action (invite) comes first, then Settings; What's new is the row after Settings.
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).focus()
    await page.keyboard.press('ArrowDown')
    await expect(whatsNew(page)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toBeHidden()
  })

  test('stays named as the account control when the sidebar is collapsed @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await expect(profileMenuButton(page)).toBeVisible()
    await profileMenuButton(page).hover()
    await expect(page.locator('.ui-tooltip')).toHaveText('Alex Admin')
  })

  test('is in the drawer on a phone and opens above it @mobile', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await workspaceMenuButton(page).click()
    const sheet = page.getByRole('dialog', { name: 'Workspace menu' })
    await expect(sheet).toBeVisible()
    await sheet.getByRole('button', { name: /What’s new/ }).click()
    await expect(dialog(page)).toBeInViewport()
  })
})
