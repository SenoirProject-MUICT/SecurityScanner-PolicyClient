import { expect, test } from '../support/fixtures'
import { enterSetupCode, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client.')

test('a fresh install opens on Create account @regression', async ({ page }) => {
  await openSetup(page)
  await enterSetupCode(page)
  await expect(heading(page, 'Choose the owner account')).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Create account' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText('Already use Zentra?')).toHaveCount(0)
})

test('an install with accounts opens on Sign in and says nothing is lost @regression', async ({ page }) => {
  await openSetup(page, { accounts: true })
  await enterSetupCode(page)
  await expect(page.getByRole('tab', { name: 'Sign in' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText('Already use Zentra?')).toBeVisible()
  await expect(page.getByText('Your workspaces, policies and members stay exactly as they are.')).toBeVisible()
})

test('someone already signed in just continues as themselves @regression', async ({ page }) => {
  await openSetup(page, { signedIn: { id: 'mock-sam', name: 'Sam Member', email: 'sam@example.com' } })
  await enterSetupCode(page)
  await expect(page.getByRole('button', { name: 'Continue as Sam Member' })).toBeVisible()
  await expect(page.getByRole('tab')).toHaveCount(0)
  await page.getByRole('button', { name: 'Use a different account' }).click()
  await expect(page.getByRole('tab', { name: 'Create account' })).toBeVisible()
})
