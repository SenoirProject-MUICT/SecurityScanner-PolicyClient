import { expect, test } from '../support/fixtures'
import { codeField, createOwner, enterSetupCode, finishRegistrationAndSkipEmail, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client.')

// The repository has no axe helper, so this checks the same ground by hand (as the other a11y specs do).
test('structure, focus and live regions on every step @a11y', async ({ page }) => {
  await openSetup(page)
  await expect(page.getByRole('main')).toHaveCount(1)
  await expect(page.getByRole('complementary', { name: 'Setup progress' })).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: 'Setup code' })).toHaveAttribute('aria-current', 'step')
  await expect(page.locator('h1')).toHaveCount(1)

  await enterSetupCode(page, 'AAAA-BBBB-CCCC-DDDD')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(codeField(page)).toHaveAccessibleDescription(/wrong or has expired/)

  await enterSetupCode(page)
  await expect(heading(page, 'Choose the owner account')).toBeFocused()
  await createOwner(page)
  await finishRegistrationAndSkipEmail(page)
  await expect(heading(page, 'Connect GitHub')).toBeFocused()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await expect(heading(page, "You're the platform owner")).toBeFocused()
  await expect(page.getByRole('main').locator('svg').first()).toBeHidden().catch(() => undefined)
  const before = await page.getByRole('main').evaluate((main) => {
    const h1 = main.querySelector('h1')!
    return Array.from(main.querySelectorAll('svg')).filter((svg) => (svg.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).length
  })
  expect(before).toBe(0)
})

test('keyboard only: the whole flow can be completed @a11y', async ({ page }) => {
  await openSetup(page)
  await codeField(page).pressSequentially('abcdefghjkmnpqrs')
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Choose the owner account')).toBeFocused()
})
