import { expect, test } from '../support/fixtures'
import { mockUrl } from '../support/env'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin, type FakeEmailService, type FakeEmailSettingsData } from '../support/admin'
import { settingsDialog, settingsTab, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Email service settings are tested against mocked platform endpoints.')

const brevoService = (overrides: Partial<FakeEmailService> = {}): FakeEmailService => ({
  id: 'svc-brevo',
  provider: 'brevo',
  label: 'Brevo',
  host: 'smtp-relay.brevo.com',
  port: 587,
  tlsMode: 'starttls',
  region: null,
  fromEmail: 'zentra@acme.example',
  fromName: 'Zentra',
  hasSecret: true,
  revision: 1,
  createdAt: '2026-12-02T09:00:00Z',
  updatedAt: '2026-12-02T09:00:00Z',
  ...overrides,
})

const resendService = (overrides: Partial<FakeEmailService> = {}): FakeEmailService => ({
  id: 'svc-resend',
  provider: 'resend',
  label: 'Resend',
  host: 'smtp.resend.com',
  port: 465,
  tlsMode: 'implicit',
  region: null,
  fromEmail: 'zentra@acme.example',
  fromName: 'Zentra',
  hasSecret: true,
  revision: 2,
  createdAt: '2026-12-12T09:00:00Z',
  updatedAt: '2026-12-12T09:00:00Z',
  ...overrides,
})

const otherService = (overrides: Partial<FakeEmailService> = {}): FakeEmailService => ({
  id: 'svc-other',
  provider: 'other',
  label: 'Office mail server',
  host: 'mail.acme.example',
  port: 587,
  tlsMode: 'starttls',
  region: null,
  fromEmail: 'it@acme.example',
  fromName: 'Zentra',
  hasSecret: true,
  revision: 1,
  createdAt: '2026-11-30T09:00:00Z',
  updatedAt: '2026-11-30T09:00:00Z',
  ...overrides,
})

const connectedState = (overrides: Partial<FakeEmailSettingsData> = {}): Partial<FakeEmailSettingsData> => ({
  activeServiceId: 'svc-brevo',
  generation: 3,
  emailLinkState: 'available',
  lastSentAt: '2026-12-18T02:14:00Z',
  failing: null,
  services: [brevoService(), resendService(), otherService()],
  ...overrides,
})

test.describe('Administration: Email service settings', () => {
  test('shows not connected state with what is off, what still works, and tooltips @smoke @a11y', async ({ page }) => {
    await fakePlatformAdmin(page, {
      email: {
        activeServiceId: null,
        generation: 1,
        emailLinkState: 'off',
        services: [],
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { level: 2, name: 'Email' })).toBeVisible()
    await expect(dialog).toContainText('Not connected')
    await expect(dialog).toContainText('Still works')
    await expect(dialog).toContainText('Invite links and join codes')
    await expect(dialog).toContainText('One-time reset links')
    await expect(dialog.getByRole('button', { name: 'Connect email' })).toBeVisible()

    const inviteTip = dialog.getByRole('button', { name: 'Invitation emails: Can’t use' })
    await inviteTip.focus()
    await expect(page.getByRole('tooltip')).toContainText('Share an invite link instead')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    // Escape on the tooltip must not close Settings.
    await expect(dialog).toBeVisible()
  })

  test('shows plain-HTTP state with sudo zentra address and allows Turn off and Delete @smoke', async ({ page }) => {
    // Run on a non-localhost HTTP origin so the localhost allowance does not mask the 5.4 screen.
    await page.route('http://zentra.example/**', async (route) => {
      const req = route.request()
      const url = req.url()
      if (url.includes('/api/v1/')) return route.fallback()
      const response = await route.fetch({ url: url.replace('http://zentra.example', mockUrl) })
      await route.fulfill({ response })
    })
    const admin = await fakePlatformAdmin(page, {
      email: {
        activeServiceId: 'svc-brevo',
        generation: 2,
        emailLinkState: 'https_required',
        services: [brevoService(), resendService()],
      },
    })
    await page.addInitScript(() => {
      window.localStorage.setItem('policy-desk.mock-auth.v1', JSON.stringify({
        id: 'user-owner',
        email: 'alex@example.com',
        name: 'Alex Morgan',
        avatarUrl: null,
      }))
    })
    await page.goto('http://zentra.example/?settings=admin-email')

    const dialog = settingsDialog(page)
    await expect(dialog).toContainText('sudo zentra address')
    await expect(dialog.getByRole('button', { name: 'Connect email' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Add a service', exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Use this one' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Send a test email' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Edit details' })).toHaveCount(0)
    const emailTip = dialog.getByRole('button', { name: 'Email: Can’t use' })
    await emailTip.click()
    await expect(page.getByRole('tooltip')).toContainText('Email needs encryption')

    // Over plain HTTP, turning off and deleting a non-active service still work.
    await dialog.getByRole('button', { name: 'Delete Resend…' }).click()
    const deleteDialog = page.getByRole('alertdialog', { name: 'Delete Resend?' })
    await deleteDialog.getByRole('button', { name: 'Delete Resend' }).click()
    await expect.poll(() => admin.calls.emailDeletes).toEqual(['svc-resend'])

    await dialog.getByRole('button', { name: 'Turn off email' }).click()
    const offDialog = page.getByRole('alertdialog', { name: 'Turn off email?' })
    await offDialog.getByRole('button', { name: 'Turn off email' }).click()
    await expect.poll(() => admin.calls.emailActiveSets).toEqual([{ serviceId: null, testId: null, generation: 2 }])
  })

  test('treats http://localhost as allowed like the server even when emailLinkState is https_required @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      email: {
        activeServiceId: 'svc-brevo',
        generation: 2,
        emailLinkState: 'https_required',
        services: [brevoService()],
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { name: 'In use' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Send a test email' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Add a service', exact: true })).toBeVisible()
  })

  test('edit keeps the typed new key after a wrong password so retry sends it @regression', async ({ page }) => {
    let attempt = 0
    const admin = await fakePlatformAdmin(page, {
      email: connectedState(),
      updateEmailService: (_id, body) => {
        attempt += 1
        if (attempt === 1) {
          return {
            status: 400,
            body: { code: 'current_password_incorrect', detail: 'Current password is incorrect.' },
          }
        }
        return {
          status: 200,
          body: resendService({ revision: 3, fromEmail: String(body.fromEmail ?? 'zentra@acme.example') }),
        }
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)

    await dialog.getByRole('button', { name: 'Actions for Resend' }).click()
    await page.getByRole('menuitem', { name: 'Edit details' }).click()
    const editDialog = page.getByRole('dialog', { name: 'Edit Resend' })

    await editDialog.getByLabel('New API key').fill('fake-new-key-for-retry')
    await editDialog.getByLabel('Your Zentra password').fill('wrong-pass')
    await editDialog.getByRole('button', { name: 'Save' }).click()

    await expect(editDialog).toContainText('That password isn’t right.')
    await expect(editDialog.getByLabel('New API key')).toHaveValue('fake-new-key-for-retry')

    // Re-enter only the password and save again; the new key must still be sent.
    await editDialog.getByLabel('Your Zentra password').fill('owner-test-pass')
    await editDialog.getByRole('button', { name: 'Save' }).click()
    await expect(editDialog).toBeHidden()
    expect(admin.calls.emailUpdates).toHaveLength(2)
    expect(admin.calls.emailUpdates[1].body.secret).toBe('fake-new-key-for-retry')
  })

  test('refreshes email status and nav badge after a test finishes @regression', async ({ page }) => {
    let pollCalls = 0
    const admin = await fakePlatformAdmin(page, {
      email: connectedState(),
      startEmailTest: (id, body) => ({
        status: 202,
        body: {
          id: 'test-refresh-1',
          serviceId: id,
          revision: Number(body.revision ?? 1),
          generation: Number(body.generation ?? 1),
          delivery: { state: 'queued', failureCode: null, updatedAt: new Date().toISOString() },
          validUntil: null,
        },
      }),
      getEmailTest: (testId) => {
        pollCalls += 1
        if (pollCalls === 1) {
          return { status: 503, body: { detail: 'Temporary blip' } }
        }
        // Now the backend records the active service as failing.
        if (admin.state.email) {
          admin.state.email = {
            ...admin.state.email,
            failing: {
              serviceId: 'svc-brevo',
              provider: 'brevo',
              label: 'Brevo',
              reason: 'auth_failed',
              since: new Date().toISOString(),
            },
          }
        }
        return {
          status: 200,
          body: {
            id: testId,
            serviceId: 'svc-brevo',
            revision: 1,
            generation: 3,
            delivery: { state: 'failed', failureCode: 'auth_failed', updatedAt: new Date().toISOString() },
            validUntil: null,
          },
        }
      },
    })

    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)
    await expect(settingsTabs(page).getByRole('tab', { name: /Email/ })).not.toContainText('Can’t send')

    await dialog.getByRole('button', { name: 'Send a test email' }).click()
    const testDialog = page.getByRole('dialog', { name: 'Send a test email' })
    await testDialog.getByLabel('Your Zentra password').fill('owner-test-pass')
    await testDialog.getByRole('button', { name: 'Send test email' }).click()

    const failedDialog = page.getByRole('dialog', { name: 'Brevo can’t send email' })
    await expect(failedDialog).toBeVisible()
    await failedDialog.getByRole('button', { name: 'Close' }).first().click()
    // Survives the single 503 poll blip AND refreshes /platform/email when finished.
    await expect(settingsTabs(page).getByRole('tab', { name: /Email/ })).toContainText('Can’t send')
    await expect(dialog.getByRole('button', { name: 'Brevo: Can’t send' })).toBeVisible()
  })

  test('adds a service (Brevo first), validates fields and digits-only port, sends test, and switches @smoke', async ({ page }) => {
    let pollCount = 0
    const admin = await fakePlatformAdmin(page, {
      email: {
        activeServiceId: null,
        generation: 1,
        emailLinkState: 'off',
        services: [],
      },
      startEmailTest: (id, body, key) => {
        expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
        return {
          status: 202,
          body: {
            id: 'test-add-1',
            serviceId: id,
            revision: Number(body.revision ?? 1),
            generation: Number(body.generation ?? 1),
            delivery: { state: 'queued', failureCode: null, updatedAt: new Date().toISOString() },
            validUntil: null,
          },
        }
      },
      getEmailTest: (testId) => {
        pollCount += 1
        return {
          status: 200,
          body: {
            id: testId,
            serviceId: 'svc-1',
            revision: 1,
            generation: 1,
            delivery: {
              state: pollCount === 1 ? 'sending' : 'submitted',
              failureCode: null,
              updatedAt: new Date().toISOString(),
            },
            validUntil: pollCount === 1 ? null : new Date(Date.now() + 600_000).toISOString(),
          },
        }
      },
    })

    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Connect email' }).click()

    const picker = page.getByRole('dialog', { name: 'Add an email service' })
    const radios = picker.getByRole('radio')
    await expect(radios).toHaveCount(4)
    await expect(radios.nth(0)).toHaveAccessibleName(/Brevo/)
    await expect(radios.nth(1)).toHaveAccessibleName(/Resend/)
    await expect(radios.nth(2)).toHaveAccessibleName(/Amazon SES/)
    await expect(radios.nth(3)).toHaveAccessibleName(/Other/)

    // Check Other SMTP digits-only port validation
    await radios.nth(3).click()
    await picker.getByRole('button', { name: /Continue with Other/ }).click()
    const otherDialog = page.getByRole('dialog', { name: 'Add Other' })
    const portInput = otherDialog.getByLabel('Port')
    await portInput.fill('587')
    await portInput.press('a')
    await expect(portInput).toHaveValue('587')
    await otherDialog.getByRole('button', { name: 'Back' }).click()

    // Now add Brevo
    await picker.getByRole('radio', { name: /Brevo/ }).click()
    await picker.getByRole('button', { name: /Continue with Brevo/ }).click()
    const brevoDialog = page.getByRole('dialog', { name: 'Add Brevo' })
    await brevoDialog.getByLabel('SMTP login').fill('fake-login@example.com')
    await brevoDialog.getByLabel('SMTP key').fill('fake-smtp-key-not-real')
    await brevoDialog.getByLabel('Send emails from').fill('zentra@acme.example')
    await brevoDialog.getByLabel('Your Zentra password').fill('owner-test-pass')
    await brevoDialog.getByRole('button', { name: 'Save and send test email' }).click()

    const arriveDialog = page.getByRole('dialog', { name: 'Did the test email arrive?' })
    await expect(arriveDialog).toBeVisible()
    await expect(arriveDialog).not.toContainText('fake-smtp-key-not-real')
    await arriveDialog.getByRole('button', { name: 'It arrived, use Brevo' }).click()

    await expect(dialog.getByRole('status').filter({ hasText: 'Emails now go through Brevo.' })).toBeVisible()
    await expect(dialog.getByRole('heading', { name: 'In use' })).toBeFocused()
    expect(admin.calls.emailCreates).toHaveLength(1)
    expect(admin.calls.emailActiveSets[0]).toMatchObject({ serviceId: 'svc-1', testId: 'test-add-1', generation: 1 })
  })

  test('shows Amazon SES region selector and sandbox warning @regression', async ({ page }) => {
    await fakePlatformAdmin(page, { email: connectedState() })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Add a service' }).click()
    const picker = page.getByRole('dialog', { name: 'Add an email service' })
    await picker.getByRole('radio', { name: /Amazon SES/ }).click()
    await picker.getByRole('button', { name: /Continue with Amazon SES/ }).click()

    const sesDialog = page.getByRole('dialog', { name: 'Add Amazon SES' })
    await expect(sesDialog.getByLabel('Region')).toBeVisible()
    await expect(sesDialog).toContainText('Ask Amazon for production access before you invite people.')
  })

  test('edits a saved service without showing the key and refuses editing active service @regression', async ({ page }) => {
    const admin = await fakePlatformAdmin(page, { email: connectedState() })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })

    const dialog = settingsDialog(page)
    // Service in use has no Delete or Edit buttons.
    await expect(dialog.getByRole('button', { name: 'Edit details' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Delete…' })).toHaveCount(0)

    await dialog.getByRole('button', { name: 'Actions for Resend' }).click()
    await page.getByRole('menuitem', { name: 'Edit details' }).click()

    const editDialog = page.getByRole('dialog', { name: 'Edit Resend' })
    await expect(editDialog.getByLabel('New API key')).toHaveValue('')
    await expect(editDialog).toContainText('A key is saved. Leave this empty to keep it.')
    await editDialog.getByLabel('Send emails from').fill('mail@acme.example')
    await editDialog.getByLabel('Your Zentra password').fill('owner-test-pass')
    await editDialog.getByRole('button', { name: 'Save' }).click()

    await expect(editDialog).toBeHidden()
    expect(admin.calls.emailUpdates).toHaveLength(1)
    expect(admin.calls.emailUpdates[0].body.secret).toBeUndefined()
    expect(admin.calls.emailUpdates[0].body.fromEmail).toBe('mail@acme.example')
    await expect(dialog).toContainText('From mail@acme.example')
  })

  test('keeps old service when switch test fails and lets owner switch back later without re-entering details @smoke', async ({ page }) => {
    let shouldFail = true
    const admin = await fakePlatformAdmin(page, {
      email: connectedState(),
      startEmailTest: (id, body) => ({
        status: 202,
        body: {
          id: `test-${shouldFail ? 'fail' : 'ok'}`,
          serviceId: id,
          revision: Number(body.revision ?? 1),
          generation: Number(body.generation ?? 1),
          delivery: {
            state: shouldFail ? 'failed' : 'submitted',
            failureCode: shouldFail ? 'provider_rejected' : null,
            updatedAt: new Date().toISOString(),
          },
          validUntil: shouldFail ? null : new Date(Date.now() + 600_000).toISOString(),
        },
      }),
    })

    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)

    // Switch to Resend — fails
    await dialog.getByRole('button', { name: 'Use this one' }).first().click()
    const switchDialog = page.getByRole('dialog', { name: 'Switch to Resend?' })
    await switchDialog.getByLabel('Your Zentra password').fill('owner-test-pass')
    await switchDialog.getByRole('button', { name: 'Send test email' }).click()

    const failedDialog = page.getByRole('dialog', { name: 'Resend can’t send email' })
    await expect(failedDialog).toContainText('Zentra didn’t switch.')
    await expect(failedDialog).toContainText('Brevo')
    expect(admin.calls.emailActiveSets).toHaveLength(0)

    // Retry — succeeds without retyping credentials
    shouldFail = false
    await failedDialog.getByRole('button', { name: 'Try again' }).click()
    const retryDialog = page.getByRole('dialog', { name: 'Switch to Resend?' })
    await retryDialog.getByLabel('Your Zentra password').fill('owner-test-pass')
    await retryDialog.getByRole('button', { name: 'Send test email' }).click()
    const arriveDialog = page.getByRole('dialog', { name: 'Did the test email arrive?' })
    await expect(arriveDialog).toBeVisible()
    await arriveDialog.getByRole('button', { name: 'It arrived, use Resend' }).click()

    await expect(dialog.getByRole('status').filter({ hasText: 'Emails now go through Resend.' })).toBeVisible()
    expect(admin.calls.emailActiveSets).toHaveLength(1)
    expect(admin.calls.emailActiveSets[0].serviceId).toBe('svc-resend')
  })

  test('shows wrong password error, 429 limit wait time, and HTTPS refusal clearly @regression', async ({ page }) => {
    let attempt = 0
    await fakePlatformAdmin(page, {
      email: connectedState(),
      startEmailTest: () => {
        attempt += 1
        if (attempt === 1) {
          return {
            status: 400,
            body: { code: 'current_password_incorrect', detail: 'Current password is incorrect.' },
          }
        }
        if (attempt === 2) {
          return {
            status: 429,
            body: { code: 'rate_limited', detail: 'Too many test emails. Try again later.' },
            headers: { 'Retry-After': '180' },
          }
        }
        return {
          status: 409,
          body: { code: 'https_required', detail: 'Set up HTTPS before you set up email.' },
        }
      },
    })

    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Send a test email' }).click()
    const testDialog = page.getByRole('dialog', { name: 'Send a test email' })

    await testDialog.getByLabel('Your Zentra password').fill('wrong-pass')
    await testDialog.getByRole('button', { name: 'Send test email' }).click()
    await expect(testDialog).toContainText('That password isn’t right.')

    await testDialog.getByLabel('Your Zentra password').fill('owner-test-pass')
    await testDialog.getByRole('button', { name: 'Send test email' }).click()
    await expect(testDialog).toContainText('Wait 3 minutes')

    await testDialog.getByLabel('Your Zentra password').fill('owner-test-pass')
    await testDialog.getByRole('button', { name: 'Send test email' }).click()
    await expect(testDialog).toContainText('Set up HTTPS before you set up email.')
  })

  test('turns email off keeping saved services, then deletes a saved service without asking for password @smoke', async ({ page }) => {
    const admin = await fakePlatformAdmin(page, { email: connectedState() })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)

    await dialog.getByRole('button', { name: 'Turn off email' }).click()
    const offDialog = page.getByRole('alertdialog', { name: 'Turn off email?' })
    await expect(offDialog).toContainText('Your saved services stay here.')
    await expect(offDialog).toContainText('Invitation emails')
    await offDialog.getByRole('button', { name: 'Turn off email' }).click()

    await expect(settingsTabs(page).getByRole('tab', { name: /Email/ })).toContainText('Off')
    await expect(dialog).toContainText('Saved services')
    expect(admin.calls.emailActiveSets).toEqual([{ serviceId: null, testId: null, generation: 3 }])

    await dialog.getByRole('button', { name: 'Actions for Resend' }).click()
    await page.getByRole('menuitem', { name: 'Delete…' }).click()
    const deleteDialog = page.getByRole('alertdialog', { name: 'Delete Resend?' })
    await expect(deleteDialog.getByLabel('Your Zentra password')).toHaveCount(0)
    await deleteDialog.getByRole('button', { name: 'Delete Resend' }).click()

    expect(admin.calls.emailDeletes).toEqual(['svc-resend'])
    await expect(dialog.getByRole('button', { name: 'Actions for Resend' })).toHaveCount(0)
  })

  test('shows Can’t send when the active service fails, with nav badge and safe reason tooltip @smoke', async ({ page }) => {
    await fakePlatformAdmin(page, {
      email: connectedState({
        failing: {
          serviceId: 'svc-brevo',
          provider: 'brevo',
          label: 'Brevo',
          reason: 'auth_failed',
          since: '2026-12-18T08:00:00Z',
        },
      }),
    })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)

    await expect(settingsTabs(page).getByRole('tab', { name: /Email/ })).toContainText('Can’t send')
    await expect(dialog.getByRole('button', { name: 'Switch to Resend' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Add Brevo again' })).toBeVisible()

    await dialog.getByRole('button', { name: 'Brevo: Can’t send' }).click()
    await expect(page.getByRole('tooltip')).toContainText('Brevo refused the login or key')

    // All buttons in the action row share the same height, Still works has no top divider,
    // and Other saved services has breathing room above its divider.
    const layout = await dialog.evaluate((root) => {
      const btns = [...root.querySelectorAll('.em-actions button')].map((b) => Math.round(b.getBoundingClientRect().height))
      const groups = [...root.querySelectorAll('.em-group')]
      const stillWorks = groups.find((g) => g.textContent?.includes('Still works'))
      const otherSaved = groups.find((g) => g.textContent?.includes('Other saved services'))
      const stillBorder = stillWorks ? getComputedStyle(stillWorks).borderTopWidth : '0px'
      const gapAboveDivider = stillWorks && otherSaved
        ? Math.round(otherSaved.getBoundingClientRect().top - stillWorks.querySelector('.fsr-list')!.getBoundingClientRect().bottom)
        : 0
      return { btns, stillBorder, gapAboveDivider }
    })
    expect(layout.btns.length).toBe(4)
    expect(new Set(layout.btns).size).toBe(1)
    expect(layout.stillBorder).toBe('0px')
    expect(layout.gapAboveDivider).toBeGreaterThanOrEqual(16)
  })

  test('disables Add a service with a tooltip at 20 saved services @regression', async ({ page }) => {
    const twenty = Array.from({ length: 20 }, (_, i) =>
      brevoService({ id: `svc-${i}`, label: `Brevo ${i + 1}` }),
    )
    await fakePlatformAdmin(page, {
      email: connectedState({
        activeServiceId: 'svc-0',
        services: twenty,
      }),
    })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('button', { name: 'Add a service', exact: true })).toBeDisabled()
    await expect(dialog).toContainText('20 saved services')
    await dialog.getByRole('button', { name: 'Why Add a service is disabled' }).focus()
    await expect(page.getByRole('tooltip')).toContainText('Delete a saved service before adding another.')
  })

  test('non-owner cannot open ?settings=admin-email @smoke', async ({ page }) => {
    await fakePlatformAdmin(page, { isPlatformOwner: false })
    const { workspaceId } = await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })

    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))
    await expect(settingsTabs(page)).not.toContainText('Email')
  })

  test('shows load error state with Try again @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      email: () => ({ status: 500, body: { detail: 'Email settings are unavailable. Try again.' } }),
    })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog).toContainText('Couldn’t load email settings')
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible()
  })

  test('a failing email trailer check does not disturb other settings pages or retry in a loop @regression', async ({ page }) => {
    let emailRequests = 0
    await fakePlatformAdmin(page, {
      email: () => {
        emailRequests += 1
        return { status: 503, body: { code: 'temporarily_unavailable', detail: 'Email settings are unavailable.' } }
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { level: 2, name: 'App update' })).toBeVisible()
    const emailTab = settingsTabs(page).getByRole('tab', { name: /Email/ })
    await expect(emailTab).toBeVisible()
    await expect(emailTab).not.toContainText('Off')
    await expect(emailTab).not.toContainText('Can’t send')
    expect(emailRequests).toBe(1)
  })

  test('works cleanly on phones with 40px status tooltip tap targets @mobile', async ({ page }) => {
    await fakePlatformAdmin(page, {
      email: {
        activeServiceId: null,
        generation: 1,
        emailLinkState: 'off',
        services: [],
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })

    const dialog = settingsDialog(page)
    const tipButton = dialog.getByRole('button', { name: 'Invitation emails: Can’t use' })
    await expect(tipButton).toBeVisible()
    const box = await tipButton.boundingBox()
    expect(box && box.height).toBeGreaterThanOrEqual(40)

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    expect(overflow).toBe(false)

    // Keep the three feature rows indented on phones.
    const indentPx = await dialog.evaluate((root) => {
      const list = root.querySelector('.fsr-list.is-indented')
      return list ? parseFloat(getComputedStyle(list).paddingLeft) : 0
    })
    expect(indentPx).toBeGreaterThanOrEqual(30)
  })

  test('keeps equal button heights and indented rows on phones when failing @mobile', async ({ page }) => {
    await fakePlatformAdmin(page, {
      email: connectedState({
        failing: {
          serviceId: 'svc-brevo',
          provider: 'brevo',
          label: 'Brevo',
          reason: 'auth_failed',
          since: '2026-12-18T08:00:00Z',
        },
      }),
    })
    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('button', { name: 'Switch to Resend' })).toBeVisible()

    const layout = await dialog.evaluate((root) => {
      const btns = [...root.querySelectorAll('.em-actions button')].map((b) => Math.round(b.getBoundingClientRect().height))
      const list = root.querySelector('.fsr-list.is-indented')
      const indentPx = list ? parseFloat(getComputedStyle(list).paddingLeft) : 0
      const groups = [...root.querySelectorAll('.em-group')]
      const stillWorks = groups.find((g) => g.textContent?.includes('Still works'))
      const otherSaved = groups.find((g) => g.textContent?.includes('Other saved services'))
      const stillBorder = stillWorks ? getComputedStyle(stillWorks).borderTopWidth : '0px'
      const gapAboveDivider = stillWorks && otherSaved
        ? Math.round(otherSaved.getBoundingClientRect().top - stillWorks.querySelector('.fsr-list')!.getBoundingClientRect().bottom)
        : 0
      return { btns, indentPx, stillBorder, gapAboveDivider }
    })
    expect(layout.btns.length).toBe(4)
    expect(new Set(layout.btns).size).toBe(1)
    expect(layout.indentPx).toBeGreaterThanOrEqual(30)
    expect(layout.stillBorder).toBe('0px')
    expect(layout.gapAboveDivider).toBeGreaterThanOrEqual(16)
  })
})
