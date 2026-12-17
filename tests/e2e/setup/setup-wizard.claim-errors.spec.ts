import { expect, test } from '../support/fixtures'
import { codeField, createOwner, enterSetupCode, expectNoPermission, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client: special codes.')

test('a code replaced meanwhile sends you back to step 1, still signed in @regression', async ({ page }) => {
  await openSetup(page)
  await enterSetupCode(page, 'SWAP-SWAP-SWAP-SWAP')
  await createOwner(page, { name: 'Alex Morgan' })

  await expect(heading(page, 'Enter your setup code')).toBeVisible()
  await expect(page.getByText('The setup code changed')).toBeVisible()
  await expect(page.getByText(/You're still signed in as alex@example.com/)).toBeVisible()
  await expect(codeField(page)).toHaveValue('')

  await enterSetupCode(page, 'ABCD-EFGH-JKMN-PQRS')
  await expect(page.getByRole('button', { name: 'Continue as Alex Morgan' })).toBeVisible()
})

test('losing the race shows the plain screen for a signed-in person @regression', async ({ page }) => {
  await openSetup(page)
  await enterSetupCode(page, 'RACE-RACE-RACE-RACE')
  await createOwner(page)

  await expectNoPermission(page)
  await expect(page.getByText(/setup/i)).toHaveCount(0)
  await page.getByRole('link', { name: 'Go to Zentra' }).click()
  await expect(page).toHaveURL(/\/$/)
})
