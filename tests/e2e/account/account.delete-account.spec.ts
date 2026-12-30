import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedMockAccountSafety } from '../support/mock-account-safety'
import { makeKey, seedApiKeys } from '../support/api-keys'
import { settleLayout } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Delete my account is drawn by the mock client.')

const settings = (page: import('@playwright/test').Page) => page.getByRole('dialog', { name: 'Settings' })

async function openDeleteFlow(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Delete my account' }).click()
  await expect(settings(page).getByRole('heading', { level: 2, name: 'Delete my account' })).toBeVisible()
}

async function confirmIdentity(page: import('@playwright/test').Page, password = 'DemoOnly') {
  const dialog = page.getByRole('alertdialog', { name: 'Confirm your identity' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Current password').fill(password)
  await dialog.getByRole('button', { name: 'Continue' }).click()
  return dialog
}

async function deleteAccountThroughDialogs(page: import('@playwright/test').Page) {
  await openDeleteFlow(page)
  await settings(page).getByRole('button', { name: 'Continue' }).click()
  await confirmIdentity(page)
  const dialog = page.getByRole('alertdialog', { name: 'Delete your account permanently?' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Type DELETE to confirm').fill('DELETE')
  await dialog.getByRole('button', { name: 'Delete my account' }).click()
}

test.describe('Delete my account', () => {
  test('shows the impact summary and deletes the account, ending the session @smoke', async ({ page }) => {
    const seeded = await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas', owned: false }] })
    await seedApiKeys(page, [
      makeKey(seeded.ids.Atlas, { id: 'key-one', name: 'CI key 1' }),
      makeKey(seeded.ids.Atlas, { id: 'key-two', name: 'CI key 2' }),
    ])
    await page.goto('/?settings=account')
    await openDeleteFlow(page)
    const content = page.getByRole('tabpanel')
    await expect(content.getByText('Your account will be deleted and you will be signed out on every device. There’s no waiting period or undo.')).toBeVisible()
    await expect(content.getByText('All 2 API keys you created. Services using them will stop.')).toBeVisible()
    await expect(content.getByText(/memberships in 1 workspace\./)).toBeVisible()
    await expect(content.getByText('The audit log keeps the name and details recorded at the time. Older text and external GitHub authorship may still identify you.')).toBeVisible()

    await content.getByRole('button', { name: 'Continue' }).click()
    const confirm = await confirmIdentity(page)
    await expect(confirm).toBeHidden()
    const final = page.getByRole('alertdialog', { name: 'Delete your account permanently?' })
    await expect(final).toBeVisible()
    const submit = final.getByRole('button', { name: 'Delete my account' })
    await expect(submit).toBeDisabled()
    await final.getByLabel('Type DELETE to confirm').fill('DELETE')
    await expect(submit).toBeEnabled()
    await submit.click()

    await expect(page).toHaveURL(/\/account-deleted$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Account deleted' })).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Complete' })).toBeVisible()
    await expect(page.evaluate(() => localStorage.getItem('policy-desk.mock-auth.v1'))).resolves.toBeNull()
    await page.getByRole('button', { name: 'Back to sign in' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  })

  test('blocks deletion when the person is the workspace owner and checks again @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await page.getByRole('button', { name: 'Delete my account' }).click()
    const content = page.getByRole('tabpanel')
    await expect(content.getByText('Deletion blocked', { exact: true })).toBeVisible()
    await expect(content.getByText('You’re the only owner of these workspaces. Transfer each one or wait for permanent deletion to finish.')).toBeVisible()
    await expect(content.getByText('E2E workspace')).toBeVisible()
    await expect(content.getByText('Active · Choose another eligible member.')).toBeVisible()
    await expect(content.getByRole('button', { name: 'Transfer ownership' })).toBeVisible()
    await content.getByRole('button', { name: 'Check again' }).click()
    await expect(content.getByText('Deletion blocked', { exact: true })).toBeVisible()
    await content.getByRole('button', { name: 'Back to account' }).click()
    await expect(page.getByRole('heading', { level: 2, name: 'Account', exact: true })).toBeVisible()
  })

  test('blocks deletion for a deleted owned workspace and links to Deleted workspaces @regression', async ({ page }) => {
    await seedMockAccountSafety(page, {
      workspaces: [{ name: 'Harbor', state: 'deleted', deletedDaysAgo: 2, daysLeft: 28 }],
      path: '/?settings=account',
    })
    await openDeleteFlow(page)
    const content = page.getByRole('tabpanel')
    await expect(content.getByText('Harbor')).toBeVisible()
    await expect(content.getByText('Deleted · Restore and transfer, or wait for permanent deletion to finish.')).toBeVisible()
    await content.getByRole('button', { name: 'Deleted workspaces' }).click()
    await expect(settings(page).getByRole('heading', { level: 2, name: 'Deleted workspaces' })).toBeVisible()
    await expect(page.getByText(/Harbor · /)).toBeVisible()
  })

  test('blocks deletion for the platform owner and opens platform ownership transfer @regression', async ({ page }) => {
    await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas' }], platformOwner: true, path: '/?settings=account' })
    await openDeleteFlow(page)
    const content = page.getByRole('tabpanel')
    await expect(content.getByText('Transfer required', { exact: true })).toBeVisible()
    await expect(content.getByText('You own this Zentra installation. Transfer platform ownership before deleting your account.')).toBeVisible()
    await content.getByRole('button', { name: 'Transfer platform ownership' }).click()
    await expect(page).toHaveURL(/settings=admin-owner/)
    await expect(settings(page).getByRole('heading', { level: 2, name: 'Platform owner' })).toBeVisible()
  })

  test('shows a password error, then moves on to the final confirmation @regression', async ({ page }) => {
    await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas', owned: false }], path: '/?settings=account' })
    await page.evaluate(() => localStorage.setItem('zentra.mock.account-deletion.fail', 'password'))
    await openDeleteFlow(page)
    await page.getByRole('button', { name: 'Continue' }).click()
    const dialog = await confirmIdentity(page)
    await expect(dialog.getByRole('alert')).toContainText('Current password is incorrect.')
    await page.evaluate(() => localStorage.removeItem('zentra.mock.account-deletion.fail'))
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('alertdialog', { name: 'Delete your account permanently?' })).toBeVisible()
  })

  test('requires a fresh authenticator code when two-step sign-in is on and rejects a backup code @regression', async ({ page }) => {
    await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas', owned: false }], path: '/?settings=account' })
    await page.evaluate(() => localStorage.setItem('zentra.mock.account-deletion.mfa', '1'))
    await openDeleteFlow(page)
    await page.getByRole('button', { name: 'Continue' }).click()
    const dialog = await confirmIdentity(page)
    await expect(dialog.getByText('Two-step verification is required before deleting this account. Enter a code from your authenticator app.')).toBeVisible()
    const code = dialog.getByLabel('Authenticator code or backup code')
    await expect(code).toBeVisible()
    await code.fill('DEMO-2831-AZ')
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(dialog.getByRole('alert')).toContainText('A backup code can’t authorize account deletion. Use a code from your authenticator app.')
    await code.fill('000000')
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(dialog.getByRole('alert')).toContainText('That code didn’t work. Enter a new code from your authenticator app.')
    await code.fill('123456')
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('alertdialog', { name: 'Delete your account permanently?' })).toBeVisible()
  })

  test('shows a clear blocked state when the server still requires proof after a code @regression', async ({ page }) => {
    await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas', owned: false }], path: '/?settings=account' })
    await page.evaluate(() => localStorage.setItem('zentra.mock.account-deletion.mfa', 'blocked'))
    await openDeleteFlow(page)
    await page.getByRole('button', { name: 'Continue' }).click()
    const dialog = await confirmIdentity(page)
    await dialog.getByLabel('Authenticator code or backup code').fill('123456')
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(dialog.getByText('Account deletion needs a fresh authenticator check that this installation can’t complete right now. Contact your platform owner through your usual company channel.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Continue' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
  })

  test('restarts password confirmation when the confirmation expired instead of asking for an MFA code @regression', async ({ page }) => {
    await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas', owned: false }], path: '/?settings=account' })
    await openDeleteFlow(page)
    await page.getByRole('button', { name: 'Continue' }).click()
    await confirmIdentity(page)
    const final = page.getByRole('alertdialog', { name: 'Delete your account permanently?' })
    await final.getByLabel('Type DELETE to confirm').fill('DELETE')
    await page.evaluate(() => localStorage.setItem('zentra.mock.account-deletion.acceptFail', 'proof'))
    await final.getByRole('button', { name: 'Delete my account' }).click()
    const again = page.getByRole('alertdialog', { name: 'Confirm your identity' })
    await expect(again).toBeVisible()
    await expect(again.getByText('Confirm your password again before deleting your account.')).toBeVisible()
    await expect(again.getByLabel('Authenticator code or backup code')).toHaveCount(0)
    await page.evaluate(() => localStorage.removeItem('zentra.mock.account-deletion.acceptFail'))
    await again.getByLabel('Current password').fill('DemoOnly')
    await again.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('alertdialog', { name: 'Delete your account permanently?' })).toBeVisible()
  })

  test('returns to the blocker list when ownership changes during confirmation @regression', async ({ page }) => {
    const seeded = await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas', owned: false }], path: '/?settings=account' })
    await openDeleteFlow(page)
    await page.getByRole('button', { name: 'Continue' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Confirm your identity' })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('Current password').fill('DemoOnly')
    // Become the owner while the confirmation dialog is open; the server re-checks ownership.
    await page.evaluate((id) => {
      const raw = JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}') as { members: Array<{ workspaceId: string; userId: string; role: string }> }
      const own = raw.members.find((member) => member.workspaceId === id && member.userId === 'mock-e2e-admin')
      if (own) own.role = 'owner'
      localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(raw))
    }, seeded.ids.Atlas)
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(dialog).toBeHidden()
    const content = page.getByRole('tabpanel')
    await expect(content.getByText('Deletion blocked', { exact: true })).toBeVisible()
    await expect(content.getByText('Atlas')).toBeVisible()
  })

  test('shows the load failure and retries the account preview @regression', async ({ page }) => {
    await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas', owned: false }], path: '/?settings=account' })
    await page.evaluate(() => sessionStorage.setItem('mock-fail:account-deletion-preview', '1'))
    await page.getByRole('button', { name: 'Delete my account' }).click()
    const content = page.getByRole('tabpanel')
    await expect(content.getByText('Couldn’t load your account details')).toBeVisible()
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:account-deletion-preview'))
    await content.getByRole('button', { name: 'Try again' }).click()
    await expect(content.getByText('Your account will be deleted and you will be signed out on every device. There’s no waiting period or undo.')).toBeVisible()
  })

  for (const [status, title, body] of [
    ['delayed', 'Cleanup delayed', 'Your account remains closed. Zentra will retry automatically.'],
    ['deleting', 'Deleting your account', 'You’re signed out on every device. Cleanup is in progress.'],
    ['lost', 'Status receipt expired', 'We can no longer show progress here. Contact company IT to check the result.'],
  ] as const) {
    test(`shows the ${status} signed-out status after deletion is accepted @regression`, async ({ page }) => {
      await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas', owned: false }], path: '/?settings=account' })
      await page.evaluate((value) => localStorage.setItem('zentra.mock.account-deletion.status', value), status)
      await deleteAccountThroughDialogs(page)
      await expect(page).toHaveURL(/\/account-deleted$/)
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
      await expect(page.getByText(body)).toBeVisible()
    })
  }

  test('without a receipt, the signed-out status page says it expired @regression', async ({ page }) => {
    await page.goto('/account-deleted')
    await expect(page.getByRole('heading', { level: 1, name: 'Status receipt expired' })).toBeVisible()
    await expect(page.getByText('We can no longer show progress here. Contact company IT to check the result.')).toBeVisible()
    await page.getByRole('button', { name: 'Back to sign in' }).click()
    await expect(page).toHaveURL(/\/login$/)
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`the account danger zone and delete flow render in ${theme} @regression`, async ({ page }) => {
      await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas', owned: false }], path: '/?settings=account' })
      await page.evaluate((value) => localStorage.setItem('zentra-theme', value), theme)
      await page.reload()
      const content = page.getByRole('tabpanel')
      await expect(content.getByRole('heading', { level: 3, name: 'Danger zone', exact: true })).toBeVisible()
      await openDeleteFlow(page)
      await expect(content.getByText('Kept in audit history')).toBeVisible()
    })
  }

  test('runs the delete flow on a phone with 44px controls and no sideways scroll @mobile', async ({ page }) => {
    await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas', owned: false }], path: '/?settings=account' })
    const content = settings(page)
    await expect(content.getByRole('heading', { level: 3, name: 'Danger zone', exact: true })).toBeVisible()
    const trigger = page.getByRole('button', { name: 'Delete my account' })
    expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await openDeleteFlow(page)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await content.getByRole('button', { name: 'Continue' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Confirm your identity' })
    await expect(dialog).toBeVisible()
    await settleLayout(page)
    expect((await dialog.getByLabel('Current password').boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await dialog.getByLabel('Current password').fill('DemoOnly')
    await dialog.getByRole('button', { name: 'Continue' }).click()
    const final = page.getByRole('alertdialog', { name: 'Delete your account permanently?' })
    await final.getByLabel('Type DELETE to confirm').fill('DELETE')
    await final.getByRole('button', { name: 'Delete my account' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Account deleted' })).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Complete' })).toBeVisible()
  })
})
