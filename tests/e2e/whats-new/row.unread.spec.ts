import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { quickSettingsButton, quickSettingsMenu, workspaceMenuButton } from '../support/sidebar'
import { fakeWhatsNew, installed } from '../support/releases'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the client; the API is faked.')

test.describe('What’s new: unread', () => {
  test('shows “New” on the row and the gear, and reading it clears both for good @smoke', async ({ page }) => {
    const fake = await fakeWhatsNew(page)
    await openMockWorkspace(page)

    const gear = quickSettingsButton(page)
    await expect(gear).toHaveAccessibleDescription('New release notes')
    await expect(workspaceMenuButton(page)).not.toHaveAccessibleDescription(/New release/)

    await workspaceMenuButton(page).click()
    const row = page.getByRole('menuitem', { name: new RegExp(`What’s new.*New release, version ${installed.replaceAll('.', '\\.')}`) })
    await expect(row).toBeVisible()
    await row.click()

    const sheet = page.getByRole('dialog', { name: 'Faster checks, calmer reviews' })
    await expect(sheet).toBeVisible()
    await expect.poll(() => fake.reads).toEqual([installed])

    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(gear).not.toHaveAccessibleDescription('New release notes')
    await workspaceMenuButton(page).click()
    const read = page.getByRole('menuitem', { name: /What’s new/ })
    await expect(read).not.toContainText('New release')
    await page.keyboard.press('Escape')

    await page.reload()
    await expect(quickSettingsButton(page)).not.toHaveAccessibleDescription('New release notes')
  })

  test('the gear popover carries the same row while unread @regression', async ({ page }) => {
    await fakeWhatsNew(page)
    await openMockWorkspace(page)
    await page.goto('/')
    await quickSettingsButton(page).click()
    await expect(quickSettingsMenu(page).getByRole('menuitem', { name: /What’s new.*New release/ })).toBeVisible()
  })
})
