import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'

const toast = (page: Page) => page.locator('[data-sonner-toast]').first()

test('on a short phone, focusing Summary leaves it visible above the sticky footer and the buttons reachable @mobile @a11y', async ({ page, team }) => {
  await page.setViewportSize({ width: 390, height: 400 })
  await team.as('admin')
  await page.goto(`/${team.workspaceId}/policies?new=1`)

  const dialog = page.getByRole('dialog', { name: 'Create a policy' })
  await expect(dialog).toBeVisible()
  const summary = dialog.getByLabel(/Summary/)

  // Move focus from the first field to Summary the way a keyboard user would.
  await dialog.getByLabel('Policy name').focus()
  await page.keyboard.press('Tab')
  await expect(summary).toBeFocused()

  // The browser scrolls the focused field into view, respecting the sticky footer's space.
  await expect.poll(async () => summary.evaluate((element) => {
    const footer = document.querySelector('.policy-dialog-footer')?.getBoundingClientRect()
    const rect = element.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return Boolean(footer) && rect.bottom <= footer!.top && hit === element
  })).toBe(true)
  await expect(summary).toBeInViewport({ ratio: 1 })

  // The footer stays reachable: it can be scrolled to and its Cancel button tapped.
  await dialog.locator('.policy-dialog-body').evaluate((element) => { element.scrollTop = element.scrollHeight })
  const cancel = dialog.getByRole('button', { name: 'Cancel' })
  await expect(cancel).toBeInViewport({ ratio: 1 })
  await cancel.click()
  await expect(dialog).toBeHidden()
})

test('on a short phone with a toast showing, focusing Summary leaves it between the toast and the footer @mobile @a11y', async ({ page, team }) => {
  await page.setViewportSize({ width: 390, height: 400 })
  const id = await team.createPolicy('admin', 'Keyboard toast', 'draft')
  await team.as('admin')

  await page.goto(`/${team.workspaceId}/policies/${id}`)
  await page.getByRole('button', { name: 'Edit' }).click()
  const dialog = page.getByRole('dialog', { name: 'Update policy' })
  await dialog.getByLabel(/Summary/).fill('Changed for the keyboard toast check.')
  await dialog.getByRole('button', { name: /Save changes|Publish policy/ }).click()
  await expect(toast(page)).toContainText(/Policy updated|Policy published/)

  // Reopen the editor while the toast is still on screen and hover it so it stays put.
  await page.getByRole('button', { name: 'Edit' }).click()
  await expect(dialog).toBeVisible()
  await toast(page).hover()

  const summary = dialog.getByLabel(/Summary/)
  await dialog.getByLabel('Policy name').focus()
  await page.keyboard.press('Tab')
  await expect(summary).toBeFocused()

  await expect.poll(async () => summary.evaluate((element) => {
    const footer = document.querySelector('.policy-dialog-footer')?.getBoundingClientRect()
    const toastBox = document.querySelector('[data-sonner-toast]')?.getBoundingClientRect()
    const rect = element.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return Boolean(footer) && Boolean(toastBox) && rect.top >= toastBox!.bottom && rect.bottom <= footer!.top && hit === element
  })).toBe(true)
  await expect(summary).toBeInViewport({ ratio: 1 })
})
