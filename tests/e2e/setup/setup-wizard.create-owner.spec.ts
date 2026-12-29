import { expect, test } from '../support/fixtures'
import { createOwner, enterSetupCode, finishRegistrationAndSkipEmail, expectNoPermission, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client. The stack run is the stack wizard spec.')

test('the first person creates the owner account and finishes @smoke', async ({ page }) => {
  await openSetup(page)
  await enterSetupCode(page)
  await expect(page.getByText('Continuing makes this account the platform owner.')).toBeVisible()
  await createOwner(page)
  await finishRegistrationAndSkipEmail(page)

  await expect(heading(page, 'Connect GitHub')).toBeVisible()
  await page.getByRole('button', { name: 'Skip for now' }).click()

  await expect(heading(page, "You're the platform owner")).toBeVisible()
  await expect(page.getByText('Workspaces stay private')).toBeVisible()
  await page.getByRole('button', { name: 'Open Zentra' }).click()

  await expect(page).not.toHaveURL(/\/setup/)
  await expect(page.getByRole('heading', { name: 'Enter your setup code' })).toHaveCount(0)

  await page.goto('/setup')
  await expectNoPermission(page)
})
