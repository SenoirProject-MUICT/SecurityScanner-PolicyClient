import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { sidebarToggle, workspaceMenuButton } from '../support/sidebar'
import { fakeWhatsNew } from '../support/releases'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The sheet is drawn by the client; the API is faked.')

test('a bottom sheet; See full changelog opens Settings › What’s new @mobile', async ({ page }) => {
  await fakeWhatsNew(page)
  await openMockWorkspace(page)
  await sidebarToggle(page).click()
  await workspaceMenuButton(page).click()
  await page.getByRole('dialog', { name: 'Workspace menu' }).getByRole('button', { name: /What’s new/ }).click()
  const sheet = page.getByRole('dialog', { name: 'Faster checks, calmer reviews' })
  await expect(sheet).toBeInViewport()
  expect((await sheet.boundingBox())!.height).toBeLessThanOrEqual(page.viewportSize()!.height * 0.87)

  await sheet.getByRole('button', { name: 'See full changelog' }).click()
  await expect(sheet).toBeHidden()
  await expect(page).toHaveURL(/\?settings=whats-new$/)
  await expect(settingsDialog(page).getByRole('heading', { level: 2, name: 'What’s new' })).toBeVisible()
})
