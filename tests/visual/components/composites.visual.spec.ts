import { openApp } from '../support/app'
import { expect, settle, test, themes } from '../support/fixtures'

// Parts of the app that only exist with the whole shell around them.
test.describe('composite parts @visual', () => {
  for (const theme of themes) {
    test(`sidebar, open and collapsed, ${theme}`, async ({ page }) => {
      await openApp(page, 'policies', { theme })
      await expect(page.getByText('Secure code review').first()).toBeVisible()
      await settle(page)
      const sidebar = page.locator('[data-slot="sidebar-container"]')
      await expect(sidebar).toHaveScreenshot(`sidebar-open-${theme}.png`)
      await page.getByRole('button', { name: 'Toggle sidebar' }).click()
      await page.mouse.move(600, 400)
      await expect(sidebar).toHaveScreenshot(`sidebar-collapsed-${theme}.png`)
    })

    test(`new policy dialog, ${theme}`, async ({ page }) => {
      await openApp(page, 'policies', { theme })
      await page.getByRole('button', { name: 'New policy' }).first().click()
      await expect(page.getByRole('dialog', { name: 'Create a policy' })).toBeVisible()
      await page.mouse.move(0, 0)
      await expect(page).toHaveScreenshot(`new-policy-dialog-${theme}.png`)
    })
  }

  test.describe('phone width', () => {
    test.use({ viewport: { width: 360, height: 780 } })
    for (const theme of themes) {
      test(`navigation drawer, ${theme}`, async ({ page }) => {
        await openApp(page, 'policies', { theme })
        await expect(page.getByText('Secure code review').first()).toBeVisible()
        await page.getByRole('button', { name: 'Toggle sidebar' }).click()
        await expect(page.getByRole('dialog')).toBeVisible()
        await expect(page).toHaveScreenshot(`navigation-drawer-${theme}.png`)
      })
    }
  })
})
