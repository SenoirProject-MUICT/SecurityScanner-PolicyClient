import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog, settingsTab, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Password reset link admin UI is tested with mocked platform endpoints.')

test.describe('Administration: Password resets', () => {
  test('only the platform owner sees Password resets; non-owner falls back to Account @smoke', async ({ page }) => {
    await fakePlatformAdmin(page, { isPlatformOwner: false })
    await openMockWorkspace(page, { path: '?settings=admin-password-resets', shell: false })

    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
    await expect(settingsTabs(page)).not.toContainText('Password resets')
  })

  test('shows email off status, handles own/missing/use_email_recovery errors, shows reset link once, and audits without the link @smoke @regression', async ({ page }) => {
    const issuedKeys: string[] = []
    let failNextNetwork = false
    let returnReplay = false
    const auditItems: Array<{ id: number; at: string; actorName: string; summary: string; note: string | null }> = [
      { id: 1, at: new Date('2026-12-18T10:00:00Z').toISOString(), actorName: 'Alex Morgan', summary: 'made a reset link for jordan@example.com', note: null },
    ]
    const admin = await fakePlatformAdmin(page, { isPlatformOwner: true })
    await page.route('**/api/v1/platform/email', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        activeServiceId: null,
        generation: 1,
        emailLinkState: 'off',
        lastSentAt: null,
        failing: null,
        services: [],
      }),
    }))
    await page.route('**/api/v1/platform/audit?area=accounts*', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: auditItems, nextBefore: null }),
    }))
    await page.route('**/api/v1/platform/password-reset-links', async (route) => {
      const headers = route.request().headers()
      issuedKeys.push(headers['idempotency-key'] ?? '')
      const body = route.request().postDataJSON() as { email?: string; currentPassword?: string }
      if (failNextNetwork) {
        failNextNetwork = false
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'Temporarily unavailable.', code: 'temporarily_unavailable' }) })
        return
      }
      if (body.email === 'missing@example.com') {
        await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: 'No account uses this address.', code: 'account_not_found' }) })
        return
      }
      if (body.email === 'riley@example.com') {
        await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: 'This person can get a link by email. Ask them to use “Forgot password?” on the sign-in page.', code: 'use_email_recovery' }) })
        return
      }
      const token = 'b'.repeat(64)
      auditItems.unshift({ id: auditItems.length + 1, at: new Date().toISOString(), actorName: 'Alex Morgan', summary: `made a reset link for ${body.email}`, note: null })
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'reset-1',
          resetUrl: returnReplay ? null : `https://zentra.example.com/reset-password#token=${token}`,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      })
    })
    expect(admin.state.isPlatformOwner).toBe(true)

    await openMockWorkspace(page, { path: '?settings=admin-password-resets', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { name: 'Password resets' })).toBeVisible()
    await expect(dialog.getByText('Help someone who forgot their password and can’t get an email.')).toBeVisible()
    await expect(dialog.getByText('Password reset emails')).toBeVisible()
    await expect(dialog.getByText('Can’t use')).toBeVisible()
    await expect(dialog.getByText('made a reset link for jordan@example.com')).toBeVisible()

    // Own account error.
    await dialog.getByLabel('Email address of the account').fill('alex@example.com')
    await dialog.getByLabel('Your Zentra password').fill('owner-pass')
    await dialog.getByRole('button', { name: 'Make reset link' }).click()
    await expect(dialog.getByText('You can’t make a link for your own account.')).toBeVisible()

    // Missing account error.
    await dialog.getByLabel('Email address of the account').fill('missing@example.com')
    await dialog.getByLabel('Your Zentra password').fill('owner-pass')
    await dialog.getByRole('button', { name: 'Make reset link' }).click()
    await expect(dialog.getByText('No account uses this address.')).toBeVisible()

    // Person who can use email.
    await dialog.getByLabel('Email address of the account').fill('riley@example.com')
    await dialog.getByLabel('Your Zentra password').fill('owner-pass')
    await dialog.getByRole('button', { name: 'Make reset link' }).click()
    await expect(dialog.getByText('This person can get a link by email. Ask them to use “Forgot password?” on the sign-in page.')).toBeVisible()

    // Retry keeps the same Idempotency-Key.
    failNextNetwork = true
    await dialog.getByLabel('Email address of the account').fill('sam@example.com')
    await dialog.getByLabel('Your Zentra password').fill('owner-pass')
    await dialog.getByRole('button', { name: 'Make reset link' }).click()
    await expect(dialog.getByRole('alert')).toBeVisible()
    const failedKey = issuedKeys.at(-1)
    expect(failedKey).toBeTruthy()

    await dialog.getByLabel('Your Zentra password').fill('owner-pass')
    await dialog.getByRole('button', { name: 'Make reset link' }).click()
    expect(issuedKeys.at(-1)).toBe(failedKey)

    // Link ready dialog shows the link once.
    const modal = page.getByRole('dialog', { name: 'Send this link to sam@example.com' })
    await expect(modal).toBeVisible()
    await expect(modal.getByLabel('Link')).toHaveValue(`https://zentra.example.com/reset-password#token=${'b'.repeat(64)}`)
    await expect(modal.getByRole('button', { name: 'Copy link' })).toBeVisible()
    await expect(modal.getByText('Works once, for 1 hour. You can’t see it again after you close this window.')).toBeVisible()
    await modal.getByRole('button', { name: 'Done' }).click()
    await expect(modal).toHaveCount(0)

    // Audit line has the email, never the token.
    await expect(dialog.getByText('made a reset link for sam@example.com')).toBeVisible()
    await expect(dialog).not.toContainText('b'.repeat(20))

    // Replay returning resetUrl: null shows a clear message without a broken link input.
    returnReplay = true
    await dialog.getByLabel('Email address of the account').fill('sam@example.com')
    await dialog.getByLabel('Your Zentra password').fill('owner-pass')
    await dialog.getByRole('button', { name: 'Make reset link' }).click()
    expect(issuedKeys.at(-1)).not.toBe(failedKey)
    const replayModal = page.getByRole('dialog', { name: 'Send this link to sam@example.com' })
    await expect(replayModal.getByLabel('Link')).toHaveCount(0)
    await expect(replayModal.getByText(/can’t be shown again/i)).toBeVisible()
    await replayModal.getByRole('button', { name: 'Done' }).click()
  })

  test('works on phone 390px as a bottom sheet with handle and link scrolled to the start @mobile @a11y', async ({ page }) => {
    await fakePlatformAdmin(page, { isPlatformOwner: true })
    await page.route('**/api/v1/platform/email', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ activeServiceId: null, generation: 1, emailLinkState: 'off', lastSentAt: null, failing: null, services: [] }),
    }))
    await page.route('**/api/v1/platform/audit?area=accounts*', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [], nextBefore: null }),
    }))
    await page.route('**/api/v1/platform/password-reset-links', (route) => route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'reset-phone-1',
        resetUrl: `https://zentra.example.com/reset-password#token=${'d'.repeat(64)}`,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      }),
    }))
    await page.setViewportSize({ width: 390, height: 844 })
    await openMockWorkspace(page, { path: '?settings=admin-password-resets', shell: false })
    const settings = settingsDialog(page)
    await expect(settings.getByRole('heading', { name: 'Password resets' })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
    expect(overflow).toBe(true)

    await settings.getByLabel('Email address of the account').fill('sam@example.com')
    await settings.getByLabel('Your Zentra password').fill('owner-pass')
    await settings.getByRole('button', { name: 'Make reset link' }).click()

    const sheet = page.getByRole('dialog', { name: 'Send this link to sam@example.com' })
    await expect(sheet).toBeVisible()
    await expect.poll(async () => {
      const box = await sheet.boundingBox()
      return box ? { x: Math.round(box.x), width: Math.round(box.width), bottom: Math.round(box.y + box.height) } : null
    }).toEqual({ x: 0, width: 390, bottom: 844 })
    await expect(sheet.locator('.pwreset-sheet-handle')).toBeVisible()

    const linkInput = sheet.getByLabel('Link')
    await expect(linkInput).toBeVisible()
    await expect.poll(() => linkInput.evaluate((el) => (el as HTMLInputElement).scrollLeft)).toBe(0)
    await sheet.getByRole('button', { name: 'Done' }).click()
    await expect(sheet).toHaveCount(0)
  })
})
