import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog, settingsTab, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Security regression checks run against mocked platform endpoints.')

test.describe('Administration: security hardening', () => {
  test('clears step-up password from input on 400 and 422 transfer errors @regression', async ({ page }) => {
    let attempt = 0
    await fakePlatformAdmin(page, {
      createTransfer: () => {
        attempt += 1
        if (attempt === 1) return { status: 400, body: { detail: 'Current password is incorrect.' } }
        return { status: 422, body: { detail: 'No Zentra account uses that email.' } }
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-owner', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Transfer ownership…' }).click()
    const transferDialog = page.getByRole('dialog', { name: 'Transfer platform ownership' })

    const emailInput = transferDialog.getByLabel('New owner’s email')
    const passwordInput = transferDialog.getByLabel('Your password')

    await emailInput.fill('ana.reyes@example.com')
    await passwordInput.fill('wrong-secret')
    await transferDialog.getByRole('button', { name: 'Send request' }).click()
    await expect(transferDialog.getByText('That password isn’t right.')).toBeVisible()
    await expect(passwordInput).toHaveValue('')

    await passwordInput.fill('real-secret')
    await transferDialog.getByRole('button', { name: 'Send request' }).click()
    await expect(transferDialog.getByText('No Zentra account uses that email. They need to sign up first.')).toBeVisible()
    await expect(passwordInput).toHaveValue('')
  })

  test('403 on mutation immediately shows lost-access even if /platform/me refetch fails @regression', async ({ page }) => {
    let failMe = false
    await fakePlatformAdmin(page, {
      putRateLimits: () => {
        failMe = true
        return { status: 403, body: { detail: 'Only the Platform owner can do this.' } }
      },
    })
    // Override /platform/me so subsequent refetches fail with 500 after the 403.
    await page.route('**/api/v1/platform/me', async (route) => {
      if (!failMe) return route.fallback()
      const origin = route.request().headers().origin ?? '*'
      return route.fulfill({
        status: 500,
        json: { detail: 'Temporary error' },
        headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' },
      })
    })

    await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })
    const dialog = settingsDialog(page)
    await dialog.getByLabel('Failed sign-ins per email').fill('8')
    await dialog.getByRole('button', { name: 'Save changes' }).click()

    await expect(dialog.getByRole('heading', { name: 'You’re no longer the platform owner' })).toBeVisible()
    await expect(settingsTabs(page)).not.toContainText('Administration')
  })

  test('omits non-https external links and blocks untrusted postManifestToGithub origins @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      github: {
        manageUrl: 'javascript:alert(1)',
        app: {
          name: 'Zentra · Acme Security',
          slug: 'zentra-acme-security',
          url: 'javascript:alert(2)',
          createdAt: '2026-11-12T14:20:00Z',
        },
      },
      githubManifest: () => ({
        status: 200,
        body: { postUrl: 'https://evil.example/settings/apps/new?state=x', manifest: { name: 'Zentra' } },
      }),
      update: {
        latest: {
          version: '1.9.0',
          tag: 'v1.9.0',
          publishedAt: '2026-12-16T08:00:00Z',
          url: 'javascript:alert(3)',
        },
      },
    })

    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Zentra · Acme Security')).toBeVisible()
    await expect(dialog.locator('a[href^="javascript:"]')).toHaveCount(0)
    await expect(dialog.getByRole('link', { name: /Manage on GitHub/ })).toHaveCount(0)

    await dialog.getByRole('button', { name: 'Replace GitHub App…' }).click()
    const alert = page.getByRole('alertdialog', { name: 'Replace the GitHub App?' })
    await alert.getByLabel(/Type zentra-acme-security to confirm/).fill('zentra-acme-security')
    await alert.getByRole('button', { name: 'Replace GitHub App' }).click()
    await expect(alert.getByRole('alert')).toContainText(/unexpected setup URL/i)

    await alert.getByRole('button', { name: 'Cancel' }).click()
    await settingsDialog(page).getByRole('tab', { name: /^App update/ }).click()
    await expect(dialog.getByText('v1.9.0 is ready to install')).toBeVisible()
    await expect(dialog.locator('a[href^="javascript:"]')).toHaveCount(0)
    await expect(dialog.getByRole('link', { name: /Release notes/ })).toHaveCount(0)
  })

  test('non-owner deep link to ?settings=admin-limits never fetches /platform/rate-limits or /platform/audit @regression', async ({ page }) => {
    const platformPaths: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname.startsWith('/api/v1/platform/')) {
        platformPaths.push(url.pathname)
      }
    })
    await fakePlatformAdmin(page, { isPlatformOwner: false })
    await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })

    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
    await expect(settingsDialog(page).getByRole('heading', { level: 2, name: 'Account', exact: true })).toBeVisible()
    expect(platformPaths.filter((p) => p !== '/api/v1/platform/me')).toEqual([])
  })
})
