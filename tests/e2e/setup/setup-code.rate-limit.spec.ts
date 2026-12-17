import { expect, test } from '../support/fixtures'
import { codeField, continueButton, enterSetupCode, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client: the 429 is a special code.')

test('too many wrong codes pause the form with a countdown, then it reopens @regression', async ({ page }) => {
  await page.clock.install()
  await openSetup(page)
  await enterSetupCode(page, 'RATE-RATE-RATE-RATE')

  await expect(page.getByRole('alert')).toContainText('Too many wrong codes')
  await expect(continueButton(page)).toHaveAccessibleName(/Try again in 1:15/)
  await expect(continueButton(page)).toHaveAttribute('aria-disabled', 'true')

  await page.clock.fastForward('01:16')

  await expect(page.getByText('You can try again now.')).toBeVisible()
  await expect(codeField(page)).toBeEnabled()
  await expect(codeField(page)).toBeFocused()
  await expect(continueButton(page)).not.toHaveAttribute('aria-disabled', 'true')
})
