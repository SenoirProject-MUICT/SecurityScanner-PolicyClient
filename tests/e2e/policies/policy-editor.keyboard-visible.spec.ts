import { expect, test } from '../support/fixtures'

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
  await dialog.evaluate((element) => { element.scrollTop = element.scrollHeight })
  const cancel = dialog.getByRole('button', { name: 'Cancel' })
  await expect(cancel).toBeInViewport({ ratio: 1 })
  await cancel.click()
  await expect(dialog).toBeHidden()
})
