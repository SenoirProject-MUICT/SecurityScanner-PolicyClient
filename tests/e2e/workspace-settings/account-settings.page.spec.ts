import { test } from '../support/fixtures'
import { expect } from '../support/onboarding'

// The Settings page is the account page; workspace settings live under /workspace-management.
test.describe('account settings', () => {
  test('uses the short Account heading and the Account settings name from the breadcrumb @regression', async ({ team }) => {
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/settings`)

    await expect(page.getByRole('heading', { level: 1, name: 'Account', exact: true })).toBeVisible()
    await expect(page.locator('.workspace-breadcrumb')).toContainText('Account settings')
    await expect(page.getByText('Your profile and how you sign in. Changes here apply in every workspace.')).toBeVisible()
    await expect(page.getByText('YOUR ACCOUNT')).toHaveCount(0)
  })

  test('keeps developer .env instructions out of a production build @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock' || Boolean(process.env.E2E_DEV_SERVER), 'The mock project serves a production build')
    const page = await team.as('admin')
    for (const path of ['settings', 'app-settings']) {
      await page.goto(`/${team.workspaceId}/${path}`)
      await expect(page.getByText(/apps\/client\/\.env/)).toHaveCount(0)
      await expect(page.getByText(/apps\/backend\/\.env/)).toHaveCount(0)
    }
  })
})
