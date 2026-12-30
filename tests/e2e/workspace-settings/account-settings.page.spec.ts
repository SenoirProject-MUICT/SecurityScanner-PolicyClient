import { test } from '../support/fixtures'
import { expect } from '../support/onboarding'

// The Settings page is the account page; workspace settings live under /workspace-management.
test.describe('account settings', () => {
  test('opens as the Account section of the Settings overlay and the old route redirects @regression', async ({ team }) => {
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/settings`)

    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}\\?settings=account$`))
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await expect(dialog.getByRole('heading', { level: 2, name: 'Account', exact: true })).toBeVisible()
    await expect(dialog.getByText('Your profile and how you sign in. Changes apply in every workspace.')).toBeVisible()
    await expect(page.getByText('YOUR ACCOUNT', { exact: true })).toHaveCount(0)
  })

  test('keeps developer .env instructions out of a production build @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock' || Boolean(process.env.E2E_DEV_SERVER), 'The mock project serves a production build')
    const page = await team.as('admin')
    for (const path of ['?settings=account', '?settings=about']) {
      await page.goto(`/${team.workspaceId}${path}`)
      await expect(page.getByText(/apps\/client\/\.env/)).toHaveCount(0)
      await expect(page.getByText(/apps\/backend\/\.env/)).toHaveCount(0)
    }
  })
})
