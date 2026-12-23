import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { profileMenuButton, sidebarToggle } from '../support/sidebar'

// Tagged @mobile, so these run in the 360px projects.
test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

test.describe('Profile menu over a bottom toast', () => {
  /*
   * The update notice is an infinite bottom-center toast on phones. Sonner draws above the drawer,
   * and this trigger sits in the same corner as the toast. Opening the drawer clears toasts so the
   * person's only route to their settings is never covered. The GitHub callback gives us a real
   * long-lived toast in mock mode, on the same surface, to hold that behaviour.
   */
  test('clears a displayed toast and still opens with its personal destinations @mobile @a11y', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    // Connect one account, then finish connecting a second: the server refuses it, and says why in a toast.
    await page.goto(`/${workspaceId}/repositories?github=confirm&token=mock-choose&installation=48213907`)
    await expect(page.getByRole('tab', { name: /Repositories/ })).toBeVisible()
    await page.goto(`/${workspaceId}/repositories?github=confirm&token=mock-choose&installation=2002`)

    const toastItem = page.locator('[data-sonner-toast]').filter({ hasText: 'Could not connect GitHub' })
    await expect(toastItem).toBeVisible()

    await sidebarToggle(page).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(toastItem).toHaveCount(0)

    await profileMenuButton(page).click()
    const sheet = page.getByRole('dialog', { name: 'Account menu' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Account', exact: true })).toBeVisible()
    await expect(sheet.getByRole('link', { name: 'App settings' })).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Sign out' })).toBeVisible()
  })
})
