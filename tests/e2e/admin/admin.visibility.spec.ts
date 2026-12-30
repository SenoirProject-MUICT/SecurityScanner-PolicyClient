import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog, settingsTab, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Administration visibility is tested against mocked platform endpoints.')

test.describe('Administration: visibility and access', () => {
  test('owner sees the Administration group with its tabs in order and the Owner tag @smoke', async ({ page }) => {
    await fakePlatformAdmin(page, { isPlatformOwner: true })
    await openMockWorkspace(page, { path: '?settings=account', shell: false })

    const tablist = settingsTabs(page)
    await expect(tablist).toContainText('Administration')
    await expect(tablist).toContainText('Owner')
    await expect(tablist.getByRole('tab')).toHaveText([
      'Account',
      'Security',
      'Deleted workspaces',
      'Appearance',
      'Notifications',
      'What’s new',
      'About',
      /App update/,
      /GitHub App/,
      /Email/,
      'Server',
      'Rate limits',
      'Feature flags',
      'Password resets',
      'Account recovery',
      'Announcements',
      /Maintenance/,
      'Platform owner',
    ])
  })

  test('non-owner never sees Administration and ?settings=admin-limits falls back to Account @smoke', async ({ page }) => {
    await fakePlatformAdmin(page, { isPlatformOwner: false })
    const { workspaceId } = await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })

    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))
    await expect(settingsTabs(page)).not.toContainText('Administration')
  })

  test('a 403 mid-session shows the lost-access screen and Go to Account @smoke', async ({ page }) => {
    let allowLimits = true
    const admin = await fakePlatformAdmin(page, {
      isPlatformOwner: true,
      rateLimits: () => {
        if (!allowLimits) return { status: 403, body: { detail: 'Only the Platform owner can do this.' } }
        return {
          status: 200,
          body: {
            values: { signInFailuresPerEmail: 10, signInFailuresPerAddress: 30, passwordChangeFailuresPerUser: 10, windowMinutes: 15 },
            defaults: { signInFailuresPerEmail: 10, signInFailuresPerAddress: 30, passwordChangeFailuresPerUser: 10, windowMinutes: 15 },
            bounds: {
              signInFailuresPerEmail: { min: 3, max: 50 },
              signInFailuresPerAddress: { min: 10, max: 300 },
              passwordChangeFailuresPerUser: { min: 3, max: 50 },
              windowMinutes: { min: 5, max: 60 },
            },
            locked: { setupCodeFailuresPerAddress: 10, setupCodeFailuresTotal: 100 },
            version: 1,
          },
        }
      },
    })
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await expect(settingsTab(page, 'Rate limits')).toBeVisible()

    // Ownership revoked before opening Rate limits
    allowLimits = false
    admin.state.isPlatformOwner = false
    await settingsTab(page, 'Rate limits').click()

    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { name: 'You’re no longer the platform owner' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Go to Account' }).click()
    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
    await expect(settingsTabs(page)).not.toContainText('Administration')
  })
})
