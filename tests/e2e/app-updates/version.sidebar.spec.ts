import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { sidebarToggle } from '../support/sidebar'
import type { Page } from '@playwright/test'

test.skip(({ mode }) => mode !== 'mock', 'The version label does not depend on the API; these run against the mock client.')

// "v1.2.0" on a release commit, "dev (abc1234)" anywhere else.
const label = /^(v\d+\.\d+\.\d+|dev \([0-9a-f]{7,}\))$/
const version = (page: Page) => page.getByRole('button', { name: /^Version .*What’s new$/ })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'What’s new' })

test.describe('Version in the sidebar footer', () => {
  test('shows the running version and opens what’s new @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(version(page)).toHaveText(/^Zentra (v\d+\.\d+\.\d+|dev \([0-9a-f]{7,}\))$/)
    await version(page).click()
    await expect(dialog(page)).toContainText('You are using')
    await expect(dialog(page)).toContainText('Release notes are not available here.')
  })

  test('works from the keyboard and returns focus @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await version(page).focus()
    await page.keyboard.press('Enter')
    await expect(dialog(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toBeHidden()
    await expect(version(page)).toBeFocused()
  })

  test('stays named as an icon when the sidebar is collapsed @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await expect(version(page)).toBeVisible()
    await version(page).hover()
    await expect(page.locator('.ui-tooltip')).toHaveText(label)
  })

  test('is in the drawer on a phone and opens above it @mobile', async ({ page }) => {
    await openMockWorkspace(page)
    await sidebarToggle(page).click()
    await version(page).click()
    await expect(dialog(page)).toBeInViewport()
  })
})
