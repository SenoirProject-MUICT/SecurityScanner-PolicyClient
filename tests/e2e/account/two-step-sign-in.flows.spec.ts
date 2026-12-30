import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog, settingsTab } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Two-step sign-in mock flows run in the mock project.')

test.describe('Two-step sign-in: personal security settings', () => {
  test('enrolls an authenticator app, saves backup codes, regenerates codes, and replaces phone @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=security', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog).toBeVisible()
    await expect(settingsTab(page, 'Security')).toHaveAttribute('aria-selected', 'true')
    await expect(dialog.getByText('Off', { exact: true })).toBeVisible()

    // Start setup -> confirm password
    await dialog.getByRole('button', { name: 'Set up' }).click()
    const setupDialog = page.getByRole('dialog', { name: 'Confirm your password' })
    await expect(setupDialog).toBeVisible()
    await setupDialog.getByLabel('Current password').fill('demo-password')
    await setupDialog.getByRole('button', { name: 'Continue' }).click()

    // QR code + manual key + verify 6-digit code
    const scanDialog = page.getByRole('dialog', { name: 'Connect your authenticator' })
    await expect(scanDialog.getByRole('img', { name: 'QR code for authenticator app setup' })).toBeVisible()
    await expect(scanDialog.getByText(/JBSW Y3DP/)).toBeVisible()
    await scanDialog.getByLabel(/Authenticator code/).fill('999999')
    await scanDialog.getByRole('button', { name: 'Verify and turn on' }).click()
    await expect(scanDialog.getByText(/didn’t work/)).toBeVisible()

    await scanDialog.getByLabel(/Authenticator code/).fill('123456')
    await scanDialog.getByRole('button', { name: 'Verify and turn on' }).click()

    // Backup codes displayed once with acknowledgement checkbox
    const codesDialog = page.getByRole('dialog', { name: 'Save your backup codes' })
    await expect(codesDialog.getByText('Two-step sign-in is on')).toBeVisible()
    const doneBtn = codesDialog.getByRole('button', { name: 'Done' })
    await expect(doneBtn).toBeDisabled()
    await codesDialog.getByLabel('I saved my backup codes').check()
    await expect(doneBtn).toBeEnabled()
    await doneBtn.click()

    // Status now shows On
    await expect(dialog.getByText('On', { exact: true })).toBeVisible()
    await expect(dialog.getByText(/10 unused/)).toBeVisible()

    // Regenerate backup codes
    await dialog.getByRole('button', { name: 'Regenerate' }).click()
    const regenDialog = page.getByRole('dialog', { name: 'Regenerate backup codes?' })
    await regenDialog.getByLabel('Current password').fill('demo-password')
    await regenDialog.getByLabel(/Authenticator code/).fill('123456')
    await regenDialog.getByRole('button', { name: 'Regenerate' }).click()
    await expect(page.getByRole('dialog', { name: 'Save your backup codes' })).toBeVisible()
    await page.getByLabel('I saved my backup codes').check()
    await page.getByRole('button', { name: 'Done' }).click()

    // Replace phone
    await dialog.getByRole('button', { name: 'Replace phone' }).click()
    const replaceDialog = page.getByRole('dialog', { name: 'Replace your phone' })
    await replaceDialog.getByLabel('Current password').fill('demo-password')
    await replaceDialog.getByLabel(/Authenticator code/).fill('123456')
    await replaceDialog.getByRole('button', { name: 'Continue' }).click()
    const swapDialog = page.getByRole('dialog', { name: 'Verify your new phone' })
    await expect(swapDialog.getByRole('img', { name: 'QR code for authenticator app setup' })).toBeVisible()
    await swapDialog.getByLabel(/Authenticator code/).fill('123456')
    await swapDialog.getByRole('button', { name: 'Replace authenticator' }).click()
    await page.getByLabel('I saved my backup codes').check()
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(dialog.getByText('On', { exact: true })).toBeVisible()
  })

  test('shows pending 24-hour recovery notice and allows the user to cancel @regression', async ({ page }) => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem('e2e-mfa-seeded')) return
      sessionStorage.setItem('e2e-mfa-seeded', '1')
      const completesAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString()
      localStorage.setItem('zentra.mock.mfa.status', JSON.stringify({
        enrolled: true,
        backupCodesRemaining: 10,
        pendingRecovery: {
          id: 'rec-user-1',
          referenceCode: 'ZR-4827-K',
          state: 'scheduled',
          requestedAt: new Date().toISOString(),
          completesAt,
          revision: 1,
        },
      }))
    })
    await openMockWorkspace(page, { path: '?settings=security', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Reset scheduled · 24-hour window')).toBeVisible()
    await expect(dialog.getByText('ZR-4827-K')).toBeVisible()

    await dialog.getByRole('button', { name: 'Cancel reset' }).click()
    const confirm = page.getByRole('dialog', { name: 'Cancel this reset?' })
    await confirm.getByRole('button', { name: 'Cancel reset' }).click()
    await expect(dialog.getByText('Reset scheduled · 24-hour window')).toHaveCount(0)
  })

  test('renders clean StateView for closed setup and unavailable settings @regression', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('zentra.mock.mfa.status', JSON.stringify({ enrolled: false, setupAllowed: false }))
    })
    await openMockWorkspace(page, { path: '?settings=security', shell: false })
    await expect(settingsDialog(page).getByRole('heading', { name: 'New setup is closed' })).toBeVisible()
  })
})

test.describe('Two-step sign-in: login challenge, re-enrollment, and public help', () => {
  test('challenges enrolled users with TOTP and backup code switch @smoke', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('zentra.mock.mfa.status', JSON.stringify({ enrolled: true, backupCodesRemaining: 10 }))
    })
    await page.goto('/login')
    await page.getByLabel('Email').fill('mina@example.test')
    await page.getByLabel('Password').fill('demo-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByRole('heading', { name: 'Check your authenticator' })).toBeVisible()
    // Cancelling the MFA step must return an empty password field
    await page.getByRole('button', { name: 'Cancel sign-in' }).click()
    await expect(page.getByLabel('Password')).toHaveValue('')

    await page.getByLabel('Password').fill('demo-password')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { name: 'Check your authenticator' })).toBeVisible()
    await page.getByLabel(/Authenticator code/).fill('000000')
    await page.getByRole('button', { name: 'Verify' }).click()
    await expect(page.getByRole('alert')).toContainText('That code didn’t work')

    // Switch to backup code
    await page.getByRole('button', { name: 'Use a backup code' }).click()
    await expect(page.getByRole('heading', { name: 'Use a backup code' })).toBeVisible()
    await page.getByLabel('Backup code').fill('DEMO-2831-AZ')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { name: 'Replace your phone soon' })).toBeVisible()
  })

  test('hands off to mandatory re-enrollment after assisted reset @regression', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('zentra.mock.mfa.status', JSON.stringify({ enrolled: false, mustReEnroll: true }))
    })
    await page.goto('/login')
    await page.getByLabel('Email').fill('mina@example.test')
    await page.getByLabel('Password').fill('demo-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByRole('heading', { name: 'Set up a new authenticator to open Zentra' })).toBeVisible()
    // Signing out from mandatory re-enrollment must return an empty password field
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByLabel('Password')).toHaveValue('')

    await page.getByLabel('Password').fill('demo-password')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { name: 'Set up a new authenticator to open Zentra' })).toBeVisible()
    await expect(page.getByRole('img', { name: 'QR code for authenticator app setup' })).toBeVisible()
    await page.getByLabel(/Authenticator code/).fill('123456')
    await page.getByRole('button', { name: 'Verify and continue' }).click()
    await expect(page.getByRole('heading', { name: 'Save your backup codes' })).toBeVisible()
    await page.getByLabel('I saved my backup codes').check()
    await page.getByRole('button', { name: 'Open workspaces' }).click()
    await expect(page).not.toHaveURL(/\/login$/)
  })

  test('public help form issues neutral reference and veto page cancels reset @regression', async ({ page }) => {
    await page.goto('/mfa-help')
    await expect(page.getByRole('heading', { name: 'Can’t use your authenticator?' })).toBeVisible()
    await page.getByRole('button', { name: 'Get help from your platform owner' }).click()
    await page.getByLabel('Email').fill('mina@example.test')
    await page.getByRole('button', { name: 'Get reference' }).click()
    await expect(page.getByRole('heading', { name: 'Your help reference' })).toBeVisible()
    await expect(page.getByText('ZR-4827-K')).toBeVisible()

    // Email veto cancellation
    const token = 'a'.repeat(64)
    await page.goto(`/mfa-recovery/cancel#token=${token}`)
    await expect(page.getByRole('heading', { name: 'Cancel this two-step reset?' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel reset' }).click()
    await expect(page.getByRole('heading', { name: 'Reset cancelled' })).toBeVisible()
  })
})

test.describe('Two-step sign-in: workspace and platform policies & assisted recovery', () => {
  test('workspace owner requires two-step sign-in for members @regression', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('zentra.mock.mfa.status', JSON.stringify({ enrolled: true, backupCodesRemaining: 10 }))
    })
    await openMockWorkspace(page, { path: '/workspace-management?section=security' })
    await expect(page.getByRole('heading', { name: 'Security' })).toBeVisible()
    await page.getByRole('button', { name: 'Require' }).click()
    const confirm = page.getByRole('alertdialog', { name: 'Require two-step sign-in?' })
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: 'Require now' }).click()
    await expect(page.getByText('Required', { exact: true })).toBeVisible()

    // Leave and reopen Security section; persisted requireMfa must still show Required
    await page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('link', { name: 'General' }).click()
    await page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('link', { name: 'Security' }).click()
    await expect(page.getByText('Required', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Stop requiring' })).toBeVisible()
  })

  test('platform owner looks up user, schedules 24h reset, and cancels request @smoke', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    await page.addInitScript(() => {
      localStorage.setItem('zentra.mock.mfa.status', JSON.stringify({ enrolled: true, backupCodesRemaining: 10 }))
    })
    await openMockWorkspace(page, { path: '?settings=admin-account-recovery', shell: false })
    const dialog = settingsDialog(page)
    await expect(settingsTab(page, 'Account recovery')).toHaveAttribute('aria-selected', 'true')

    await dialog.getByLabel('Sign-in email').fill('mina@example.test')
    await dialog.getByLabel('Current password').fill('demo-password')
    await dialog.getByLabel(/Authenticator code/).fill('123456')
    await dialog.getByRole('button', { name: 'Find account' }).click()

    await expect(dialog.getByText('Mina Lee · mina@example.test')).toBeVisible()
    await dialog.getByRole('button', { name: 'Review reset' }).click()

    // Fill out fields for account A, cancel back to lookup, then select account B and confirm fields are reset
    const firstSchedule = page.getByRole('dialog', { name: 'Schedule two-step reset' })
    await firstSchedule.getByLabel('How did you verify identity?').selectOption('in_person')
    await firstSchedule.getByLabel(/Reason/).fill('Reason for account A')
    await firstSchedule.getByLabel('I verified this person through a known channel').check()
    await firstSchedule.getByLabel('I notified an independent contact').check()
    await firstSchedule.getByRole('button', { name: 'Cancel' }).click()
    await dialog.getByRole('button', { name: 'Back to lookup' }).click()

    await dialog.getByLabel('Sign-in email').fill('other@example.test')
    await dialog.getByLabel('Current password').fill('demo-password')
    await dialog.getByLabel(/Authenticator code/).fill('123456')
    await dialog.getByRole('button', { name: 'Find account' }).click()
    await expect(dialog.getByText('other · other@example.test')).toBeVisible()
    await dialog.getByRole('button', { name: 'Review reset' }).click()

    const scheduleDialog = page.getByRole('dialog', { name: 'Schedule two-step reset' })
    await expect(scheduleDialog.getByLabel('How did you verify identity?')).toHaveValue('')
    await expect(scheduleDialog.getByLabel(/Reason/)).toHaveValue('')
    await expect(scheduleDialog.getByLabel('I verified this person through a known channel')).not.toBeChecked()
    await expect(scheduleDialog.getByLabel('I notified an independent contact')).not.toBeChecked()
    await scheduleDialog.getByLabel('How did you verify identity?').selectOption('directory_phone')
    await scheduleDialog.getByLabel(/Reason/).fill('Lost phone and backup codes')
    await scheduleDialog.getByLabel('I verified this person through a known channel').check()
    await scheduleDialog.getByLabel('I notified an independent contact').check()
    await scheduleDialog.getByRole('button', { name: 'Schedule two-step reset' }).click()

    await expect(dialog.getByText('ZR-4827-K')).toBeVisible()
    await expect(dialog.locator('.mfa-recovery-item .mfa-status', { hasText: 'Scheduled' })).toBeVisible()

    // Owner cancels scheduled reset
    await dialog.getByRole('button', { name: 'Cancel reset' }).click()
    const cancelDialog = page.getByRole('dialog', { name: 'Cancel this reset?' })
    await cancelDialog.getByRole('button', { name: 'Cancel reset' }).click()
    await expect(dialog.locator('.mfa-recovery-item .mfa-status', { hasText: 'Cancelled' })).toBeVisible()
  })

  test('platform owner sees close confirmation for Allow new two-step setup flag @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    await openMockWorkspace(page, { path: '?settings=admin-flags', shell: false })
    const panel = settingsDialog(page).getByRole('tabpanel', { name: 'Feature flags' })
    const twoStepSwitch = panel.getByRole('switch', { name: 'Allow new two-step setup' })
    await expect(twoStepSwitch).toBeChecked()
    await twoStepSwitch.click()
    const confirm = page.getByRole('alertdialog', { name: 'Close new two-step setup?' })
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: 'Close new setup' }).click()
    await expect(twoStepSwitch).not.toBeChecked()
  })
})

test.describe('Two-step sign-in: mobile 390px layout', () => {
  test('renders Security settings, MFA challenge, and Account recovery without overflow @mobile @regression', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openMockWorkspace(page, { path: '?settings=security', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Set up' })).toBeVisible()
    const overflowSecurity = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    expect(overflowSecurity).toBe(false)

    await seedPlatform(page, { owner: true })
    await page.addInitScript(() => {
      localStorage.setItem('zentra.mock.mfa.status', JSON.stringify({ enrolled: true, backupCodesRemaining: 10 }))
    })
    await openMockWorkspace(page, { path: '?settings=admin-account-recovery', shell: false })
    await expect(settingsDialog(page).getByRole('button', { name: 'Find account' })).toBeVisible()
    const overflowRecovery = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    expect(overflowRecovery).toBe(false)
  })
})
