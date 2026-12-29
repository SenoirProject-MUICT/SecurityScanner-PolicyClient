import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { createOwner, enterSetupCode, finishRegistrationAndSkipEmail, expectNoPermission, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client.')

test('every step fits the phone and its buttons are tall enough @mobile', async ({ page }) => {
  await openSetup(page)
  await expect(page.getByText('Step 1 of 6 · Setup code')).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  const box = await page.getByRole('button', { name: 'Continue' }).boundingBox()
  expect(Math.round(box!.height)).toBeGreaterThanOrEqual(48)

  await enterSetupCode(page)
  await expect(page.getByText('Step 2 of 6 · Owner account')).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  await createOwner(page)
  await finishRegistrationAndSkipEmail(page)
  await expect(heading(page, 'Connect GitHub')).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await expect(heading(page, "You're the platform owner")).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
})

test('the no-permission screen fits the phone @mobile', async ({ page }) => {
  await openSetup(page, { state: 'done' }, '/setup')
  await expectNoPermission(page)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
})
