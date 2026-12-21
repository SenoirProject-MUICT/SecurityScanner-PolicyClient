import { expect, test } from '../support/fixtures'
import { codeField, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client: the stack gate is covered by the stack wizard specs.')

test.describe('setup gate: while setup is open the wizard is the only thing', () => {
  for (const path of ['/', '/login', '/abc/policies']) {
    test(`${path} shows the setup code step on /setup @smoke`, async ({ page }) => {
      await openSetup(page, {}, path)

      await expect(heading(page, 'Enter your setup code')).toBeVisible()
      await expect(page).toHaveURL(/\/setup$/)
      await expect(codeField(page)).toBeFocused()
      await expect(page.getByRole('link', { name: 'Sign in' })).toHaveCount(0)
      await expect(page.getByRole('navigation')).toHaveCount(0)
      await expect(page.getByRole('heading', { name: 'Welcome back' })).toHaveCount(0)
    })
  }

  test('"I don\'t have a code" explains there is no way around @regression', async ({ page }) => {
    await openSetup(page)
    await page.getByRole('button', { name: "I don't have a code" }).click()
    await expect(page.getByText('Only someone with access to the server can finish setup, so there is no way around this screen.')).toBeVisible()
  })

  test('setup done: the app opens as before @smoke', async ({ page }) => {
    await openSetup(page, { state: 'done' }, '/login')
    await expect(page.getByRole('heading', { name: 'Enter your setup code' })).toHaveCount(0)
    await expect(page).toHaveURL(/\/login$/)
  })
})
