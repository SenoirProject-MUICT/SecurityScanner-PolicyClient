import { expect, test } from '../support/fixtures'
import { filterSheet, filtersButton, NOW, openAuditLog } from '../support/audit-log'

test.skip(({ mode }) => mode !== 'mock', 'Exercises the client date picker in the mock workspace.')

test('the custom range calendar can be opened and dismissed by keyboard @a11y @mobile @regression', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.clock.setFixedTime(NOW)
  await openAuditLog(page, { theme: 'dark', query: '?range=custom&from=2026-12-20' })
  await filtersButton(page).click()
  const sheet = filterSheet(page)
  const trigger = sheet.getByRole('button', { name: /From.*20 Dec/ })
  await trigger.focus()
  await trigger.press('Enter')
  const picker = page.getByRole('dialog', { name: 'Choose dates' })
  await expect(picker).toBeVisible()
  await expect(picker.getByRole('grid', { name: 'December 2026' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await expect(trigger).toBeFocused()
  await expect(sheet).toBeVisible()
})
