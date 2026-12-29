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
  await expect(heading(page, 'Connect GitHub')).toBeVisible()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await expect(heading(page, "You're the platform owner")).toBeVisible()
})
