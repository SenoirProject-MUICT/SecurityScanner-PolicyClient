import { expect, test } from '../support/fixtures'
import { signOutFromApp } from '../support/onboarding'

test.describe('session expiry and sign-out', () => {
  test('signing out in one tab redirects a second open tab to sign-in @regression', async ({ team }) => {
    const firstTab = await team.as('member')
    await firstTab.goto(`/${team.workspaceId}/policies`)
    await expect(firstTab.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()

    const secondTab = await firstTab.context().newPage()
    try {
      await secondTab.goto(`/${team.workspaceId}/policies`)
      await expect(secondTab.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()

      await signOutFromApp(firstTab)
      await expect(firstTab).toHaveURL(/\/login/)
      await expect(secondTab).toHaveURL(/\/login/)
    } finally {
      await secondTab.close()
    }
  })

  test('an invalid or expired API session redirects to sign-in on the next request @regression', async ({ mode, team }) => {
    test.skip(mode !== 'stack', 'needs the real API session flow')

    const page = await team.as('owner')
    await page.goto(`/${team.workspaceId}/policies`)
    await expect(page.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()

    await page.evaluate(() => {
      window.localStorage.setItem(
        'policy-desk.api-auth.v1',
        JSON.stringify({ accessToken: 'dead', refreshToken: 'dead', expiresAt: 1 }),
      )
    })

    await page.getByRole('button', { name: /^Workspace menu/ }).click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(/\/login/)
  })
})
