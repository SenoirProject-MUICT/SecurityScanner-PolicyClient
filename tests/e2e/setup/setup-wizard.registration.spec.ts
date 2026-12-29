import { expect, test } from '../support/fixtures'
import { createOwner, enterSetupCode, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock setup wizard')

test('registration defaults to invitation only before the optional steps @smoke @mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openSetup(page)
  await enterSetupCode(page)
  await createOwner(page)

  await expect(heading(page, 'Who can register?')).toBeVisible()
  await expect(page.getByRole('radio', { name: /Only people with an invitation/ })).toBeChecked()
  await page.getByRole('button', { name: 'Continue' }).click()

  await expect(heading(page, 'Connect email')).toBeVisible()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await expect(heading(page, 'Continue without email?')).toBeVisible()
  await page.getByRole('button', { name: 'Continue without email' }).click()
  await expect(heading(page, 'Connect GitHub')).toBeVisible()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await expect(heading(page, "You're the platform owner")).toBeVisible()
})

test('the owner can change the choice by keyboard and retry a failed save @a11y @regression', async ({ page }) => {
  await openSetup(page)
  await enterSetupCode(page)
  await createOwner(page)

  await expect(heading(page, 'Who can register?')).toBeFocused()
  const closed = page.getByRole('radio', { name: /Only people with an invitation/ })
  const open = page.getByRole('radio', { name: /Anyone who can open this Zentra/ })
  await closed.focus()
  await page.keyboard.press('ArrowDown')
  await expect(open).toBeChecked()

  await page.evaluate(() => localStorage.setItem('zentra.mock.platform.flags.error', '500'))
  const submit = page.getByRole('button', { name: 'Continue', exact: true })
  await submit.click()
  await expect(page.getByRole('alert')).toHaveText('Couldn’t save. Check your connection and try again.')
  await expect(open).toBeChecked()

  await page.evaluate(() => localStorage.removeItem('zentra.mock.platform.flags.error'))
  await submit.click()
  await expect(heading(page, 'Connect email')).toBeVisible()
})
