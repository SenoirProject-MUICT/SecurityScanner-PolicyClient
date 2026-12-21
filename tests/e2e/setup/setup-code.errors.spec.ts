import { expect, test } from '../support/fixtures'
import { codeField, enterSetupCode, expectNoPermission, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client: special codes.')

test('a wrong code shows the error, marks the field and selects it @regression', async ({ page }) => {
  await openSetup(page)
  await enterSetupCode(page, 'AAAA-BBBB-CCCC-DDDD')

  await expect(page.getByText('That setup code is wrong or has expired. Check the terminal running pnpm start.')).toBeVisible()
  await expect(codeField(page)).toHaveAttribute('aria-invalid', 'true')
  await expect(codeField(page)).toBeFocused()
  await expect(codeField(page)).toHaveValue('AAAA-BBBB-CCCC-DDDD')
})

test('a code for a setup that finished meanwhile shows the plain screen and never says so @regression', async ({ page }) => {
  await openSetup(page)
  await enterSetupCode(page, 'TAKE-TAKE-TAKE-TAKE')

  await expectNoPermission(page)
  await expect(page.getByText(/setup is already complete/i)).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Sign in' })).toHaveCount(1)
})
