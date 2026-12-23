import { expect, test } from '../support/fixtures'
import { fakePlatformAdmin } from '../support/admin'
import { connectDialog } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The mock client holds the GitHub App state.')

test.describe('Connect GitHub on first entry', () => {
  // The prompt only appears while the server has no App, when creating one also takes the platform owner. Every
  // case holds that role, so the others still turn on what they name; the ordinary owner's case removes it.
  test.beforeEach(async ({ page }) => { await fakePlatformAdmin(page) })

  test('appears for an owner when GitHub is not connected, and Not now keeps it away @smoke', async ({ page }) => {
    await openMockWorkspace(page, { githubPrompt: true, shell: false })
    const dialog = connectDialog(page)

    await expect(dialog.getByRole('heading', { name: 'Connect GitHub' })).toBeVisible()
    await expect(dialog).toContainText('This is optional, and you can do it later in Settings.')
    await expect(dialog.getByRole('button', { name: 'Register it under an organization instead' })).toHaveAttribute('aria-expanded', 'false')
    await expect(dialog.getByRole('button', { name: 'Continue to GitHub' })).toBeFocused()

    await dialog.getByRole('button', { name: 'Not now' }).click()
    await expect(dialog).toHaveCount(0)

    await page.reload()
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.waitForTimeout(900)
    await expect(connectDialog(page)).toHaveCount(0)
  })

  test('counts Escape as dismissing it @regression', async ({ page }) => {
    await openMockWorkspace(page, { githubPrompt: true, shell: false })
    await expect(connectDialog(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(connectDialog(page)).toHaveCount(0)
    await page.reload()
    await page.waitForTimeout(900)
    await expect(connectDialog(page)).toHaveCount(0)
  })

  test('is not shown when GitHub is already connected @regression', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('policy-desk.github-app.v1', JSON.stringify({ appName: 'Zentra', appSlug: 'zentra', appUrl: 'https://github.com/apps/zentra', target: { type: 'personal', login: 'someone' }, connectedAt: new Date().toISOString(), workspaceId: 'other' }))
    })
    await openMockWorkspace(page, { githubPrompt: true, shell: false })
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.waitForTimeout(900)
    await expect(connectDialog(page)).toHaveCount(0)
  })

  for (const persona of ['reviewer', 'security_admin'] as const) {
    test(`is never shown to a ${persona} @regression`, async ({ page, team }) => {
      await page.addInitScript(() => sessionStorage.setItem('e2e-github-prompt', 'on'))
      await team.as(persona)
      await page.goto(`/${team.workspaceId}`)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await page.waitForTimeout(900)
      await expect(connectDialog(page)).toHaveCount(0)
    })
  }

  test('is not shown to a workspace owner who is not the platform owner @regression', async ({ page }) => {
    await fakePlatformAdmin(page, { isPlatformOwner: false })
    await openMockWorkspace(page, { githubPrompt: true, shell: false })
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.waitForTimeout(900)
    await expect(connectDialog(page)).toHaveCount(0)
  })

  test('owning another workspace offers nothing in one you only review @regression', async ({ page }) => {
    await openMockWorkspace(page, { githubPrompt: true, role: 'reviewer', ownsElsewhere: true, shell: false })
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.waitForTimeout(900)
    await expect(connectDialog(page)).toHaveCount(0)
  })

  test('after dismissing, the same action lives in GitHub settings @regression', async ({ page }) => {
    await fakePlatformAdmin(page, { github: { connected: false, source: null, app: null, target: null, manageUrl: null, canReplace: false } })
    const { workspaceId } = await openMockWorkspace(page, { githubPrompt: true, shell: false })
    await connectDialog(page).getByRole('button', { name: 'Not now' }).click()
    await page.goto(`/${workspaceId}?settings=admin-github`)
    const connect = settingsDialog(page).getByRole('button', { name: 'Connect GitHub', exact: true })
    await expect(connect).toBeVisible()
    await expect(connectDialog(page)).toHaveCount(0)
    await connect.click()
    await expect(connectDialog(page)).toBeVisible()
  })
})
