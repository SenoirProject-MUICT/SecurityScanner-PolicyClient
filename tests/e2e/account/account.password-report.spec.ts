import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { watchPasswordChange } from '../support/password-report'

test.skip(({ mode }) => mode !== 'mock', 'The report is read from the form, against the mock auth.')

// The full-server smoke test prints this line into a public CI log when a password change fails.
test('the failure report says what the form and the request did, never a password @regression', async ({ page }) => {
  const passwords = { current: 'old-password-1', next: 'new-password-1' }
  const report = watchPasswordChange(page, passwords)
  await openMockWorkspace(page, { path: '?settings=account', shell: false })
  await page.getByRole('button', { name: 'Change password' }).click()
  await page.getByLabel('Current password', { exact: true }).fill(passwords.current + passwords.next)
  await page.getByLabel('Confirm new password', { exact: true }).fill(passwords.next)
  await page.getByRole('button', { name: 'Update password', exact: true }).click()
  await expect(page.locator('#password-new-error')).toBeVisible()

  expect(await report()).toBe('SAFE: password-change request=none fields=other,empty,ok'
    + ' errors="Use at least 8 characters.","Passwords don\'t match." alert=none button="Update password" toasts=none')

  // The mock sends nothing over the network, so the request is made by hand.
  await page.route('**/api/v1/auth/me/password', (route) => route.fulfill({ status: 503 }))
  await page.evaluate(() => fetch('/api/v1/auth/me/password', { method: 'POST' }))
  await expect.poll(report).toMatch(/ request=503 after=\d+ms /)
  expect(await report()).not.toContain('password-1')
})
