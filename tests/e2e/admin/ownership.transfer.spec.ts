import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Ownership transfer is tested against mocked platform endpoints.')

test.describe('Administration: Platform owner transfer', () => {
  for (const device of ['desktop', 'phone'] as const) {
    test(`Escape closes only the transfer dialog and restores focus (${device}) @a11y${device === 'phone' ? ' @mobile' : ''}`, async ({ page }) => {
      await fakePlatformAdmin(page)
      await openMockWorkspace(page, { path: '?settings=admin-owner', shell: false })
      const settings = settingsDialog(page)
      const trigger = settings.getByRole('button', { name: 'Transfer ownership…' })
      await trigger.focus()
      await page.keyboard.press('Enter')

      const transfer = page.getByRole('dialog', { name: 'Transfer platform ownership' })
      await expect(transfer.getByRole('textbox', { name: 'New owner’s email' })).toBeFocused()
      await expect(page.locator('[data-slot="dialog-overlay"][data-open]')).toBeVisible()
      await page.keyboard.press('Escape')

      await expect(transfer).toBeHidden()
      await expect(settings.getByRole('heading', { name: 'Platform owner' })).toBeVisible()
      await expect(trigger).toBeFocused()

      await page.keyboard.press('Escape')
      await expect(settings).toBeHidden()
    })
  }

  test('opens dialog focused on email, shows password/email errors, creates pending transfer, and cancels it @regression', async ({ page }) => {
    let attempt = 0
    const admin = await fakePlatformAdmin(page, {
      createTransfer: ({ email, password }) => {
        attempt += 1
        if (attempt === 1) return { status: 400, body: { detail: 'Current password is incorrect.' } }
        if (attempt === 2) return { status: 422, body: { detail: 'No Zentra account uses that email.' } }
        if (attempt === 3) return { status: 422, body: { detail: 'Enter another account’s email.' } }
        const transfer = {
          id: 'tr-123',
          toEmail: email,
          createdAt: '2026-12-18T09:30:00Z',
          expiresAt: '2026-12-25T09:30:00Z',
        }
        if (admin.state.owner) admin.state.owner = { ...admin.state.owner, pendingTransfer: transfer }
        expect(password).toBe('correct-password')
        return { status: 201, body: { id: transfer.id, toEmail: transfer.toEmail, expiresAt: transfer.expiresAt } }
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-owner', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('heading', { level: 2, name: 'Platform owner' })).toBeVisible()
    await expect(dialog.getByText('Mali Srisuk')).toBeVisible()
    await expect(dialog.getByText('pnpm reset-platform-owner')).toBeVisible()

    await dialog.getByRole('button', { name: 'Transfer ownership…' }).click()
    const transferDialog = page.getByRole('dialog', { name: 'Transfer platform ownership' })
    await expect(transferDialog).toBeVisible()

    const emailInput = transferDialog.getByLabel('New owner’s email')
    const passwordInput = transferDialog.getByLabel('Your password')
    await expect(emailInput).toBeFocused()

    await emailInput.fill('ana.reyes@example.com')
    await passwordInput.fill('wrong-password')
    await transferDialog.getByRole('button', { name: 'Send request' }).click()
    await expect(transferDialog.getByText('That password isn’t right.')).toBeVisible()

    await passwordInput.fill('correct-password')
    await transferDialog.getByRole('button', { name: 'Send request' }).click()
    await expect(transferDialog.getByText('No Zentra account uses that email. They need to sign up first.')).toBeVisible()
    await expect(passwordInput).toHaveValue('')

    await passwordInput.fill('correct-password')
    await transferDialog.getByRole('button', { name: 'Send request' }).click()
    await expect(transferDialog.getByText('That’s your own email.')).toBeVisible()
    await expect(passwordInput).toHaveValue('')

    await passwordInput.fill('correct-password')
    await transferDialog.getByRole('button', { name: 'Send request' }).click()
    await expect(transferDialog).toBeHidden()

    await expect(dialog.getByText('Waiting for ana.reyes@example.com to accept')).toBeVisible()
    await expect(settingsTabs(page).getByRole('tab', { name: /Platform owner/ })).toContainText('Pending')

    await dialog.getByRole('button', { name: 'Cancel request' }).click()
    await expect.poll(() => admin.calls.transferCancels).toEqual(['tr-123'])
    await expect(dialog.getByRole('button', { name: 'Transfer ownership…' })).toBeVisible()
  })
})
