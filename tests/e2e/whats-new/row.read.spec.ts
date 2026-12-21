import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { quickSettingsButton, quickSettingsMenu, workspaceMenuButton } from '../support/sidebar'
import { fakeWhatsNew } from '../support/releases'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the client; the API is faked.')

const whatsNewRow = (page: import('@playwright/test').Page) => page.getByRole('menuitem', { name: /What’s new/ })

test.describe('What’s new: nothing unread', () => {
  const cases = [
    { name: 'read', options: { unread: null } },
    { name: 'still loading', options: { delayMs: 3000 } },
    { name: 'failing', options: { failWith: 500 } },
  ] as const
  for (const { name, options } of cases) {
    test(`${name}: looks like today with the build label, no “New” and no gear item @regression`, async ({ page }) => {
      await fakeWhatsNew(page, options)
      await openMockWorkspace(page)
      await workspaceMenuButton(page).click()
      await expect(whatsNewRow(page)).not.toContainText(/New (release|·)/)
      await expect(whatsNewRow(page).locator('.shell-menu-end')).not.toHaveClass(/is-new/)
      await page.keyboard.press('Escape')
      await quickSettingsButton(page).click()
      await expect(quickSettingsMenu(page).getByRole('menuitem', { name: /What’s new/ })).toHaveCount(0)
    })
  }

  test('the row still opens the latest notes when read @regression', async ({ page }) => {
    await fakeWhatsNew(page, { unread: null })
    await openMockWorkspace(page)
    await workspaceMenuButton(page).click()
    await whatsNewRow(page).click()
    await expect(page.getByRole('dialog', { name: 'Faster checks, calmer reviews' })).toBeVisible()
  })
})
