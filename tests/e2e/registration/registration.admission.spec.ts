import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Mock registration capabilities')

for (const policy of ['open', 'inviteOrCode', 'unreadable'] as const) {
  test(`create account follows the ${policy} registration policy @regression`, async ({ page }) => {
    await page.addInitScript((registration) => {
      localStorage.setItem('zentra.mock.auth.capabilities', JSON.stringify({
        registration: registration === 'unreadable' ? 'open' : registration,
        registrationPolicyAvailable: registration !== 'unreadable',
        emailLinkState: 'off',
      }))
    }, policy)
    await page.goto('/login?mode=create')

    if (policy === 'open') {
      await expect(page.getByLabel('Your name')).toBeVisible()
      await expect(page.getByLabel('Join code')).toHaveCount(0)
    } else {
      await expect(page.getByLabel('Join code')).toBeVisible()
      await page.getByRole('button', { name: 'I don’t have a link or a code' }).click()
      await expect(page.getByText(/The owner of a workspace can send you an invite link/)).toBeVisible()
    }
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  })
}

test('a capabilities request failure still requires a join code @regression', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zentra.mock.auth.capabilities.error', '1'))
  await page.goto('/login?mode=create')
  await expect(page.getByLabel('Join code')).toBeVisible()
})
