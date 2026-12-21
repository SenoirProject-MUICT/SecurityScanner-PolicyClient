import { expect, test } from '../support/fixtures'
import { expectNoPermission, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client.')

test.describe('after setup nobody can open the setup page', () => {
  test('signed out: /setup and /setup/anything show the plain screen @smoke', async ({ page }) => {
    for (const path of ['/setup', '/setup/anything']) {
      await openSetup(page, { state: 'done' }, path)
      await expectNoPermission(page)
      await expect(page).toHaveURL(new RegExp(`${path}$`))
      const main = page.getByRole('main')
      await expect(main).not.toHaveText(/setup|owner|code/i)
      await expect(main.locator('svg')).toHaveCount(0)
      await expect(page).toHaveTitle('No permission · Zentra')
      await expect(main.getByRole('link', { name: 'Sign in' }).or(main.getByRole('button', { name: 'Sign in' }))).toHaveCount(1)
    }
  })

  test('its one action opens the login page @regression', async ({ page }) => {
    await openSetup(page, { state: 'done' }, '/setup')
    await page.getByRole('link', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/login/)
  })

  test('signed in: the same screen with Go to Zentra @smoke', async ({ page }) => {
    await openSetup(page, { state: 'done', signedIn: { id: 'mock-member', name: 'Sam Member', email: 'sam@example.com' } }, '/setup')
    await expectNoPermission(page)
    await expect(page.getByRole('link', { name: 'Go to Zentra' })).toHaveCount(1)
    await expect(page.getByRole('link', { name: 'Sign in' })).toHaveCount(0)
  })

  test('the GitHub return address is the same screen for a normal member @regression', async ({ page }) => {
    await openSetup(page, { state: 'done', signedIn: { id: 'mock-member', name: 'Sam Member', email: 'sam@example.com' } }, '/setup/github?result=connected')
    await expect(heading(page, "You don't have permission to view this page")).toBeVisible()
  })
})
