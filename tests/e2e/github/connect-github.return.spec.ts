import { expect, test } from '../support/fixtures'
import { fakePlatformAdmin } from '../support/admin'
import { connectDialog, githubRegion } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'The mock client holds the GitHub App state.')

const noPlatformGithub = { github: { connected: false, source: null, app: null, target: null, installation: null, manageUrl: null, canReplace: false, sync: null } } as const

const reasons = [
  ['invalid_state', 'We couldn’t verify this request.', 'For your security nothing was saved. Start again from Zentra.'],
  ['expired_state', 'The link from GitHub expired.', 'GitHub’s setup link is valid for 10 minutes. Start again and finish it in one go.'],
  ['not_admin', 'Only workspace owners can connect GitHub.', 'Ask an owner to open the GitHub connection in Settings.'],
  ['cancelled', 'You cancelled on GitHub.', 'Nothing was connected. You can start again whenever you like.'],
  ['already_connected', 'GitHub is already connected.', 'Someone connected it while you were away. Refresh to see it.'],
  ['owner_mismatch', 'GitHub created the app under a different account.', 'The app must belong to the account or organization you chose. Start again and keep your choice on GitHub.'],
  ['github_error', 'GitHub returned an error.', 'Nothing was saved. Try again in a moment; if it keeps happening, check the server logs.'],
  ['something_new', 'GitHub returned an error.', 'Nothing was saved. Try again in a moment; if it keeps happening, check the server logs.'],
] as const

test.describe('Returning from GitHub', () => {
  for (const [reason, title, message] of reasons) {
    test(`explains ${reason}, and closing clears the address @regression`, async ({ page }) => {
      await fakePlatformAdmin(page, noPlatformGithub)
      await openMockWorkspace(page, { path: `?settings=admin-github&github_app=error&reason=${reason}`, shell: false })
      const dialog = connectDialog(page)
      await expect(dialog.getByRole('heading', { name: 'GitHub didn’t finish' })).toBeVisible()
      await expect(dialog).toContainText('Nothing was saved, so you can try again.')
      await expect(dialog.getByRole('alert')).toContainText(title)
      await expect(dialog.getByRole('alert')).toContainText(message)
      await expect(dialog.getByRole('button', { name: 'Try again' })).toBeFocused()

      await dialog.getByRole('button', { name: 'Close' }).first().click()
      await expect(dialog).toHaveCount(0)
      await expect(page).not.toHaveURL(/github_app|reason=/)
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
    })
  }

  test('Try again goes back to the picker, and submits the manifest @smoke', async ({ page }) => {
    const { calls } = await fakePlatformAdmin(page, { ...noPlatformGithub, githubManifest: () => ({ status: 200, body: { postUrl: '', manifest: {} } }) })
    await openMockWorkspace(page, { path: '?settings=admin-github&github_app=error&reason=cancelled', shell: false })
    const dialog = connectDialog(page)
    await dialog.getByRole('button', { name: 'Try again' }).click()
    await expect(dialog.getByRole('heading', { name: 'Connect GitHub' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Continue to GitHub' }).click()
    await expect.poll(() => calls.githubManifests).toEqual([{ target: 'personal' }])
  })

  test('Code review redirects a legacy failed return to Workspace Settings → Integrations @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '/repositories?github_app=error&reason=expired_state', shell: false })
    await expect(page).toHaveURL(/\/workspace-management\?.*section=integrations/)
    await expect(connectDialog(page).getByRole('alert')).toContainText('The link from GitHub expired.')
    await expect(connectDialog(page).getByRole('button', { name: 'Try again' })).toHaveCount(0)
    await connectDialog(page).getByRole('button', { name: 'Close' }).first().click()
    await expect(page).not.toHaveURL(/github_app|reason=/)
    await expect(githubRegion(page)).toBeVisible()
  })
})
