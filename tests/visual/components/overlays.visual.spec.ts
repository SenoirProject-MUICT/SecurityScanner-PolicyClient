import { expect, settle, test, themes } from '../support/fixtures'
import { openStory } from '../support/gallery'

const modal = [
  { story: 'dialog', trigger: 'Open dialog', role: 'dialog' },
  { story: 'alert-dialog', trigger: 'Open alert dialog', role: 'alertdialog' },
  { story: 'sheet', trigger: 'Open sheet', role: 'dialog' },
] as const

test.describe('overlays @visual', () => {
  for (const theme of themes) {
    for (const { story, trigger, role } of modal) {
      test(`${story}, ${theme}`, async ({ page }) => {
        await openStory(page, story, theme)
        await page.getByRole('button', { name: trigger }).click()
        await expect(page.getByRole(role)).toBeVisible()
        await page.mouse.move(0, 0)
        await expect(page).toHaveScreenshot(`${story}-${theme}.png`)
      })
    }

    test(`select list, ${theme}`, async ({ page }) => {
      await openStory(page, 'select', theme)
      // Open from the keyboard: the list opens over the trigger, and a highlight that follows a
      // pointer there comes and goes between captures. This one follows focus.
      // Park the pointer first, then wait until focus and the highlight have both landed on the
      // chosen option and the list has been painted there.
      await page.mouse.move(0, 0)
      await page.getByRole('combobox', { name: 'Role, chosen' }).press('Enter')
      const option = page.getByRole('option', { name: 'Member' })
      await expect(option).toBeFocused()
      await expect(option).toHaveAttribute('data-highlighted', '')
      await settle(page)
      await expect(page).toHaveScreenshot(`select-open-${theme}.png`)
    })

    test(`dropdown menu, ${theme}`, async ({ page }) => {
      await openStory(page, 'dropdown-menu', theme)
      await page.getByRole('button', { name: 'Open menu' }).press('Enter')
      await expect(page.getByRole('menuitemradio', { name: 'Acme Security' })).toBeFocused()
      await settle(page)
      await expect(page).toHaveScreenshot(`dropdown-menu-${theme}.png`)
    })

    test(`popover, ${theme}`, async ({ page }) => {
      await openStory(page, 'popover', theme)
      await page.getByRole('button', { name: 'Open popover' }).press('Enter')
      await expect(page.getByRole('button', { name: 'Create join code' })).toBeFocused()
      await settle(page)
      await expect(page).toHaveScreenshot(`popover-${theme}.png`)
    })

    test(`tooltip, ${theme}`, async ({ page }) => {
      await openStory(page, 'tooltip', theme)
      await page.getByRole('button', { name: 'Hover me' }).hover()
      await expect(page.getByText('Copies the join code')).toBeVisible()
      await expect(page).toHaveScreenshot(`tooltip-${theme}.png`)
    })

    test(`toasts, ${theme}`, async ({ page }) => {
      await openStory(page, 'sonner', theme)
      await expect(page.getByText('Sync started')).toBeVisible()
      await expect(page.getByText('Policy published')).toBeVisible()
      await expect(page).toHaveScreenshot(`sonner-${theme}.png`)
    })
  }
})
