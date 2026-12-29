import { expect, test } from '../support/fixtures'
import { codeField, createOwner, enterSetupCode, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client.')

test('Back from step 2 keeps the code @regression', async ({ page }) => {
  await openSetup(page)
  await enterSetupCode(page)
  await page.getByRole('button', { name: 'Setup code' }).click()
  await expect(heading(page, 'Enter your setup code')).toBeVisible()
  await expect(codeField(page)).toHaveValue('ABCD-EFGH-JKMN-PQRS')
})

test('after the claim there is no way back and a reload resumes @regression', async ({ page }) => {
  await openSetup(page)
  await enterSetupCode(page)
  await createOwner(page)
  await expect(heading(page, 'Who can register?')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Setup code' })).toHaveCount(0)
  await expect(page.getByText('Steps 1 and 2 are final.')).toBeVisible()

  await page.reload()

  await expect(heading(page, 'Who can register?')).toBeVisible()
  await expect(page.getByText('Steps 1 and 2 are final.')).toBeVisible()

  await page.goBack().catch(() => undefined)
  await expect(heading(page, 'Choose the owner account')).toHaveCount(0)
})

test('reloading before the claim loses the code, by design @regression', async ({ page }) => {
  await openSetup(page)
  await enterSetupCode(page)
  await expect(heading(page, 'Choose the owner account')).toBeVisible()
  await page.reload()
  await expect(heading(page, 'Enter your setup code')).toBeVisible()
  await expect(codeField(page)).toHaveValue('')
})
