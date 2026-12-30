import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedMockAccountSafety } from '../support/mock-account-safety'
import { settleLayout } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Deleted workspaces are drawn by the mock client.')

const settings = (page: Page) => page.getByRole('dialog', { name: 'Settings' })
const deletedListUrl = '/?settings=deleted-workspaces'

async function openDeletedList(page: Page) {
  await expect(settings(page).getByRole('heading', { level: 2, name: 'Deleted workspaces' })).toBeVisible()
}

test.describe('Delete workspace and 30-day restore', () => {
  test('workspace settings deletes into the 30-day trash and shows the deadline @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '/workspace-management?section=danger', shell: false, workspaceName: 'Atlas' })
    await page.getByRole('button', { name: 'Delete workspace' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete Atlas?' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Everyone loses access now. You can restore Atlas for 30 days. After that, workspace data and files are permanently removed. Audit records are kept.')
    await expect(dialog).toContainText('GitHub sync, scans and notifications stop. API keys, invitations and join codes are revoked immediately.')
    const confirm = dialog.getByRole('button', { name: 'Delete workspace' })
    await expect(confirm).toBeDisabled()
    await dialog.getByLabel('Type Atlas to confirm').fill('Atlas')
    await expect(confirm).toBeEnabled()
    await confirm.click()

    await expect(page.getByRole('heading', { level: 1, name: 'Atlas deleted' })).toBeVisible()
    await expect(page.getByText('30 days left')).toBeVisible()
    await expect(page.getByText(/Restore this workspace by .*ICT\. Only you can restore it\./)).toBeVisible()
    await expect(page.getByText('Create new keys and invitations after restoring.')).toBeVisible()
    await page.getByRole('button', { name: 'Deleted workspaces' }).click()
    await openDeletedList(page)
    const content = page.getByRole('tabpanel')
    await expect(content.getByText(/Atlas · [A-Z0-9]{4}/)).toBeVisible()
    await expect(content.getByRole('button', { name: 'Restore' })).toBeVisible()
  })

  test('lists deleted workspaces with the time left and hides actions once expired or purging @regression', async ({ page }) => {
    await seedMockAccountSafety(page, {
      workspaces: [
        { name: 'Atlas', state: 'deleted', daysLeft: 30, revision: 2 },
        { name: 'Studio', state: 'deleted', daysLeft: 2, revision: 2 },
        { name: 'Harbor', state: 'deleted', daysLeft: 4 / 24, revision: 2 },
        { name: 'Old', state: 'deleted', daysLeft: -1 / 24, revision: 2 },
        { name: 'Archived', state: 'purging', daysLeft: 10, revision: 3 },
      ],
      path: deletedListUrl,
    })
    await openDeletedList(page)
    const content = page.getByRole('tabpanel')
    await expect(content.getByText('30 days left')).toBeVisible()
    await expect(content.getByText('2 days left')).toBeVisible()
    await expect(content.getByText('4 hours left')).toBeVisible()
    await expect(content.getByText('Expired')).toBeVisible()
    await expect(content.getByText('Removing')).toBeVisible()
    await expect(content.getByRole('button', { name: 'Restore' })).toHaveCount(3)
    await expect(content.getByText(/Deleted \d+ \w+ \d{4}/).first()).toBeVisible()
    await expect(content.getByText(/Restore by \d+ \w+ \d{4}, \d{2}:\d{2} ICT/).first()).toBeVisible()
    await expect(content.getByRole('link', { name: 'All workspaces' })).toBeVisible()
  })

  test('a just-deleted workspace appears from the result link even after an empty cached list @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=deleted-workspaces', shell: false })
    await openDeletedList(page)
    await expect(page.getByRole('tabpanel').getByText('No deleted workspaces')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settings(page)).toBeHidden()
    await page.getByRole('button', { name: 'Workspace menu, currently E2E workspace' }).click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('link', { name: 'Danger zone', exact: true }).click()
    await page.getByRole('button', { name: 'Delete workspace' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete E2E workspace?' })
    await dialog.getByLabel('Type E2E workspace to confirm').fill('E2E workspace')
    await dialog.getByRole('button', { name: 'Delete workspace' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'E2E workspace deleted' })).toBeVisible()
    await page.getByRole('button', { name: 'Deleted workspaces' }).click()
    await openDeletedList(page)
    const content = page.getByRole('tabpanel')
    await expect(content.getByText(/E2E workspace · [A-Z0-9]{4}/)).toBeVisible()
    await expect(content.getByRole('button', { name: 'Restore' })).toBeVisible()
  })

  test('clears the deletion result when another account takes over the browser @regression', async ({ page }) => {
    const seeded = await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas' }] })
    await page.goto(`/${seeded.ids.Atlas}/workspace-management?section=danger`)
    await page.getByRole('button', { name: 'Delete workspace' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete Atlas?' })
    await dialog.getByLabel('Type Atlas to confirm').fill('Atlas')
    await dialog.getByRole('button', { name: 'Delete workspace' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Atlas deleted' })).toBeVisible()

    // Another tab signs in as a different account.
    await page.evaluate(() => {
      const next = JSON.stringify({ id: 'someone-else', name: 'Other Person', email: 'other@example.com' })
      localStorage.setItem('policy-desk.mock-auth.v1', next)
      window.dispatchEvent(new StorageEvent('storage', { key: 'policy-desk.mock-auth.v1', newValue: next }))
    })
    await expect(page.getByRole('heading', { name: 'Set up your workspace' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Atlas deleted' })).toHaveCount(0)
  })

  test('creating a workspace after deleting one never reuses the deleted workspace id or name @regression', async ({ page }) => {
    await seedMockAccountSafety(page, { workspaces: [], path: '/' })
    await expect(page.getByRole('heading', { name: 'Set up your workspace' })).toBeVisible()

    async function createWorkspace(name: string) {
      await page.getByRole('button', { name: /^Create a workspace/ }).click()
      await page.getByLabel('Workspace name').fill(name)
      await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
      await expect(page.getByRole('button', { name: `Workspace menu, currently ${name}` })).toBeVisible()
    }

    await createWorkspace('First')
    await page.getByRole('button', { name: 'Workspace menu, currently First' }).click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('link', { name: 'Danger zone', exact: true }).click()
    await page.getByRole('button', { name: 'Delete workspace' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete First?' })
    await dialog.getByLabel('Type First to confirm').fill('First')
    await dialog.getByRole('button', { name: 'Delete workspace' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'First deleted' })).toBeVisible()
    await page.getByRole('link', { name: 'All workspaces' }).click()
    await expect(page.getByRole('heading', { name: 'Set up your workspace' })).toBeVisible()

    await createWorkspace('Second')
    await page.getByRole('button', { name: 'Workspace menu, currently Second' }).click()
    await page.getByRole('menuitem', { name: 'Deleted workspaces' }).click()
    await openDeletedList(page)
    const content = page.getByRole('tabpanel')
    await expect(content.getByText(/First · [A-Z0-9]{4}/)).toBeVisible()
    await expect(content.getByText(/Second · [A-Z0-9]{4}/)).toHaveCount(0)
  })

  test('loads more than one page of deleted workspaces with Load more @regression', async ({ page }) => {
    const workspaces = Array.from({ length: 52 }, (_, index) => ({
      name: `Workspace ${String(index + 1).padStart(2, '0')}`,
      state: 'deleted' as const,
      daysLeft: 30,
      revision: 2,
    }))
    await seedMockAccountSafety(page, { workspaces, path: deletedListUrl })
    await openDeletedList(page)
    const content = page.getByRole('tabpanel')
    await expect(content.locator('.dw-row')).toHaveCount(50)
    const more = content.getByRole('button', { name: 'Load more' })
    await expect(more).toBeVisible()
    await expect(content.getByText(/Workspace 51 ·/)).toHaveCount(0)
    await more.click()
    await expect(content.locator('.dw-row')).toHaveCount(52)
    await expect(content.getByText(/Workspace 51 ·/)).toBeVisible()
    await expect(more).toHaveCount(0)
  })

  test('restores a workspace, allows an optional rename, and shows the paused GitHub state @regression', async ({ page }) => {
    await seedMockAccountSafety(page, {
      workspaces: [{ name: 'Atlas', state: 'deleted', daysLeft: 30, revision: 2, hasIntegrations: true }],
      path: deletedListUrl,
    })
    await openDeletedList(page)
    await page.getByRole('tabpanel').getByRole('button', { name: 'Restore' }).click()
    const dialog = page.getByRole('dialog', { name: 'Restore workspace' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Restore by')
    await expect(dialog).toContainText('Active members regain access. Disabled members stay disabled. GitHub stays paused. Old API keys, invitations and join codes stay revoked.')
    const name = dialog.getByLabel('Workspace name (optional)')
    await expect(name).toHaveValue('Atlas')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()

    await page.getByRole('tabpanel').getByRole('button', { name: 'Restore' }).click()
    const second = page.getByRole('dialog', { name: 'Restore workspace' })
    await second.getByLabel('Workspace name (optional)').fill('Atlas Copy')
    await second.getByRole('button', { name: 'Restore' }).click()
    const content = page.getByRole('tabpanel')
    await expect(content.getByRole('status').filter({ hasText: 'Atlas Copy restored' })).toBeVisible()
    await expect(content.getByRole('heading', { level: 3, name: 'Workspace restored' })).toBeVisible()
    await expect(content.getByText('GitHub is paused. Old API keys, invitations and join codes stay revoked. Create new keys and invitations as needed.')).toBeVisible()
    await expect(content.getByText('Check installation and repository access before restarting sync.')).toBeVisible()
    await expect(content.getByRole('button', { name: 'Reconnect GitHub' })).toBeVisible()
    await expect(content.getByText('Existing active members have access again.')).toBeVisible()
    await content.getByRole('button', { name: 'Deleted workspaces' }).click()
    await expect(content.getByText('No deleted workspaces')).toBeVisible()

    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Atlas Copy' }).first()).toBeVisible()
  })

  test('shows each restore failure without losing the dialog @regression', async ({ page }) => {
    await seedMockAccountSafety(page, {
      workspaces: [{ name: 'Atlas', state: 'deleted', daysLeft: 30, revision: 2 }],
      path: deletedListUrl,
    })
    await openDeletedList(page)
    const cases = [
      ['window_closed', 'The 30-day restore window for this workspace has closed.'],
      ['revision_conflict', 'This workspace changed before it could be restored. Refresh and try again.'],
      ['not_found', 'This workspace could not be found.'],
      ['already_active', 'This workspace is already active.'],
      ['invalid_name', 'Enter a workspace name up to 100 characters.'],
    ] as const
    for (const [mode, message] of cases) {
      await page.evaluate((value) => localStorage.setItem('zentra.mock.restore.error', value), mode)
      await page.getByRole('tabpanel').getByRole('button', { name: 'Restore' }).click()
      const dialog = page.getByRole('dialog', { name: 'Restore workspace' })
      await dialog.getByRole('button', { name: 'Restore' }).click()
      await expect(dialog.getByRole('alert')).toContainText(message)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toBeHidden()
    }
  })

  test('shows the empty state and recovers after a list failure @regression', async ({ page }) => {
    await seedMockAccountSafety(page, { workspaces: [{ name: 'Atlas' }], path: deletedListUrl })
    await openDeletedList(page)
    const content = page.getByRole('tabpanel')
    await expect(content.getByText('No deleted workspaces')).toBeVisible()
    await expect(content.getByText('Workspaces you delete appear here for 30 days.')).toBeVisible()
    await content.getByRole('link', { name: 'All workspaces' }).click()
    await expect(page).not.toHaveURL(/settings=/)

    await page.evaluate(() => {
      sessionStorage.setItem('mock-fail:deleted-workspaces', '1')
      const raw = JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}') as { workspaces: Array<Record<string, unknown>> }
      raw.workspaces[0].lifecycleState = 'deleted'
      raw.workspaces[0].deletedAt = new Date().toISOString()
      raw.workspaces[0].purgeAfter = new Date(Date.now() + 30 * 86_400_000).toISOString()
      raw.workspaces[0].lifecycleRevision = 2
      localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(raw))
    })
    await page.goto(deletedListUrl)
    await openDeletedList(page)
    await expect(content.getByText('Couldn’t load deleted workspaces')).toBeVisible()
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:deleted-workspaces'))
    await content.getByRole('button', { name: 'Try again' }).click()
    await expect(content.getByText(/Atlas · [A-Z0-9]{4}/)).toBeVisible()
  })

  test('keeps the last saved list visible when a refresh fails @regression', async ({ page }) => {
    await seedMockAccountSafety(page, {
      workspaces: [{ name: 'Atlas', state: 'deleted', daysLeft: 30, revision: 2 }],
      path: deletedListUrl,
    })
    await openDeletedList(page)
    const content = page.getByRole('tabpanel')
    await expect(content.getByText(/Atlas · [A-Z0-9]{4}/)).toBeVisible()
    // A failed restore asks the list to refresh while the network is down: the saved list stays.
    await page.evaluate(() => {
      sessionStorage.setItem('mock-fail:deleted-workspaces', '1')
      localStorage.setItem('zentra.mock.restore.error', 'window_closed')
    })
    await content.getByRole('button', { name: 'Restore' }).click()
    const dialog = page.getByRole('dialog', { name: 'Restore workspace' })
    await dialog.getByRole('button', { name: 'Restore' }).click()
    await expect(dialog.getByRole('alert')).toContainText('The 30-day restore window for this workspace has closed.')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    await expect(content.getByText('Couldn’t refresh. Showing the last saved list. Check the deadline again before restoring.')).toBeVisible()
    await expect(content.getByText(/Atlas · [A-Z0-9]{4}/)).toBeVisible()
    await page.evaluate(() => {
      sessionStorage.removeItem('mock-fail:deleted-workspaces')
      localStorage.removeItem('zentra.mock.restore.error')
    })
    await content.getByRole('button', { name: 'Try again' }).click()
    await expect(content.getByText('Couldn’t refresh. Showing the last saved list. Check the deadline again before restoring.')).toBeHidden()
  })

  test('opens Deleted workspaces from All workspaces, the workspace menu, and Workspace settings @regression', async ({ page }) => {
    const seeded = await seedMockAccountSafety(page, {
      workspaces: [
        { name: 'Atlas' },
        { name: 'Harbor', state: 'deleted', daysLeft: 28, revision: 2 },
      ],
      path: '/',
    })
    await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Deleted workspaces' }).click()
    await openDeletedList(page)
    await expect(page.getByRole('tabpanel').getByText(/Harbor · [A-Z0-9]{4}/)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settings(page)).toBeHidden()

    await page.goto(`/${seeded.ids.Atlas}`)
    await page.getByRole('button', { name: 'Workspace menu, currently Atlas' }).click()
    await page.getByRole('menuitem', { name: 'Deleted workspaces' }).click()
    await openDeletedList(page)
    await page.keyboard.press('Escape')

    await page.goto(`/${seeded.ids.Atlas}/workspace-management?section=danger`)
    await expect(page.getByRole('heading', { level: 1, name: 'Danger zone' })).toBeVisible()
    await page.getByRole('link', { name: 'Deleted workspaces' }).click()
    await openDeletedList(page)
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`the deleted workspaces list and restore dialog render in ${theme} @regression`, async ({ page }) => {
      await seedMockAccountSafety(page, {
        workspaces: [{ name: 'Atlas', state: 'deleted', daysLeft: 30, revision: 2 }],
        path: deletedListUrl,
      })
      await page.evaluate((value) => localStorage.setItem('zentra-theme', value), theme)
      await page.reload()
      await openDeletedList(page)
      const content = page.getByRole('tabpanel')
      await expect(content.getByText(/Atlas · [A-Z0-9]{4}/)).toBeVisible()
      await expect(content.getByText('30 days left')).toBeVisible()
      await content.getByRole('button', { name: 'Restore' }).click()
      await expect(page.getByRole('dialog', { name: 'Restore workspace' })).toBeVisible()
    })
  }

  test('deletes and restores on a phone with 44px controls and no sideways scroll @mobile', async ({ page }) => {
    await openMockWorkspace(page, { path: '/workspace-management?section=danger', shell: false, workspaceName: 'Atlas' })
    await page.getByRole('button', { name: 'Delete workspace' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete Atlas?' })
    await expect(dialog).toBeVisible()
    await settleLayout(page)
    expect((await dialog.getByLabel('Type Atlas to confirm').boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await dialog.getByLabel('Type Atlas to confirm').fill('Atlas')
    await dialog.getByRole('button', { name: 'Delete workspace' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Atlas deleted' })).toBeVisible()
    await page.getByRole('button', { name: 'Deleted workspaces' }).click()
    await openDeletedList(page)
    const content = settings(page)
    const restore = content.getByRole('button', { name: 'Restore' })
    expect((await restore.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await restore.click()
    const restoreDialog = page.getByRole('dialog', { name: 'Restore workspace' })
    await expect(restoreDialog).toBeVisible()
    await settleLayout(page)
    expect((await restoreDialog.getByRole('button', { name: 'Restore' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await restoreDialog.getByRole('button', { name: 'Restore' }).click()
    await expect(content.getByRole('heading', { level: 3, name: 'Workspace restored' })).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
