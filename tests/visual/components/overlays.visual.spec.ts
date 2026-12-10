import { expect, test, themes } from '../support/fixtures'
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
      await page.getByRole('combobox', { name: 'Role, chosen' }).click()
      // The list opens under the pointer, so whether an option is highlighted depends on timing.
      // Point at one on purpose and wait for the highlight.
      const option = page.getByRole('option', { name: 'Member' })
      await option.hover()
      await expect(option).toHaveAttribute('data-highlighted', '')
      await expect(page).toHaveScreenshot(`select-open-${theme}.png`)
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
