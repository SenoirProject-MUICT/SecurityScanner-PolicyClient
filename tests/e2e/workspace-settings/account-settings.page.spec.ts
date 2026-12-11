import { test } from '../support/fixtures'
import { expect } from '../support/onboarding'

// The Settings page is the account page; workspace settings live under /workspace-management.
test.describe('account settings', () => {
  test('uses the account name from the menu and breadcrumb @regression', async ({ team }) => {
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/settings`)

    await expect(page.getByRole('heading', { name: 'Account settings', exact: true })).toBeVisible()
    await expect(page.getByText('YOUR ACCOUNT')).toBeVisible()
    await expect(page.getByText('Manage your profile and see how the app is connected.')).toBeVisible()
  })

  test('keeps developer .env instructions out of a production build @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock' || Boolean(process.env.E2E_DEV_SERVER), 'The mock project serves a production build')
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/settings`)

    await expect(page.getByRole('heading', { name: 'Account settings', exact: true })).toBeVisible()
    await expect(page.getByText(/apps\/client\/\.env/)).toHaveCount(0)
    await expect(page.getByText(/apps\/backend\/\.env/)).toHaveCount(0)
  })
})
