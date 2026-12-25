import { expect, test } from '../support/fixtures'
import { NOW, auditEntry, countLine, many, openAuditLog, people, row, setFlag } from '../support/audit-log'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'These states are drawn by the web client; they run against the mock client.')
test.use({ timezoneId: 'Asia/Bangkok' })
test.beforeEach(({ page }) => page.clock.setFixedTime(NOW))

const started = auditEntry({ id: '1', at: '2026-12-18T03:03:00Z', action: 'workspace.audit_started', actor: people.zentra })

test.describe('Audit log states', () => {
  test('shows the shape of the list while loading @regression', async ({ page }) => {
    await openAuditLog(page, { flags: { 'mock-delay:audit-log': '60000' } })
    await expect(page.getByRole('status').filter({ hasText: 'Loading the audit log' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Audit log', level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeDisabled()
  })

  test('says the log did not load, and loads it on Try again @regression', async ({ page }) => {
    await openAuditLog(page, { flags: { 'mock-fail:audit-log': '1' } })
    const alert = page.getByRole('alert')
    await expect(alert.getByRole('heading', { name: 'Couldn’t load the audit log' })).toBeVisible()
    await expect(alert).toContainText('The log itself is not affected. Check your connection, then try again.')
    await setFlag(page, 'mock-fail:audit-log', null)
    await alert.getByRole('button', { name: 'Try again' }).click()
    await expect(countLine(page)).toHaveText('8 entries')
  })

  test('keeps the entries on screen when a refresh fails @regression', async ({ page }) => {
    await openAuditLog(page)
    await expect(countLine(page)).toHaveText('8 entries')
    await setFlag(page, 'mock-fail:audit-log', '1')
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
    const notice = page.getByRole('alert')
    await expect(notice).toContainText('New entries couldn’t be loaded. The list below may be out of date.')
    await expect(row(page, /approved Block secrets/)).toBeVisible()
    await setFlag(page, 'mock-fail:audit-log', null)
    await notice.getByRole('button', { name: 'Try again' }).click()
    await expect(notice).toHaveCount(0)
  })

  test('says so under the list when older entries fail to load @regression', async ({ page }) => {
    await openAuditLog(page, { entries: many(60), flags: { 'mock-fail:audit-log-older': '1' } })
    await page.getByRole('button', { name: 'Show older entries' }).click()
    const notice = page.getByRole('alert')
    await expect(notice).toContainText('Older entries couldn’t be loaded.')
    await expect(row(page, /created the label Label 1$/)).toHaveCount(0)
    await expect(countLine(page)).toHaveText('Showing the latest 50 entries')
    await setFlag(page, 'mock-fail:audit-log-older', null)
    await notice.getByRole('button', { name: 'Try again' }).click()
    await expect(countLine(page)).toHaveText('60 entries')
  })

  test('keeps the first entry above the drawing when nothing has changed since @regression', async ({ page }) => {
    const { workspaceId } = await openAuditLog(page, { entries: [started] })
    await expect(row(page, /Zentra started recording changes/)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Nothing has changed yet' })).toBeVisible()
    await expect(page.getByText('The next change in this workspace will be written here.')).toBeVisible()
    await page.getByRole('button', { name: 'Open policies' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies`))
  })

  test('tells a reviewer who can read it, and asks the server for nothing @smoke @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { role: 'reviewer' })
    // Any request would show this failure.
    await setFlag(page, 'mock-fail:audit-log', '1')
    await expect(page.locator('[data-sidebar="sidebar"]').getByText('Workspace', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Audit log' })).toHaveCount(0)
    await page.goto(`/${workspaceId}/audit-log`)
    await expect(page.getByRole('heading', { name: 'You can’t open the audit log' })).toBeVisible()
    await expect(page.getByText('Only the workspace owner and security admins can read it. Ask one of them if you need to know about a change.')).toBeVisible()
    await expect(page.getByRole('searchbox', { name: 'Search what was changed' })).toHaveCount(0)
    expect(await page.evaluate(() => localStorage.getItem('policy-desk.audit-log.v1'))).toBeNull()
    await page.getByRole('button', { name: 'Back to Overview' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/?$`))
  })

  test('shows the same page when the server refuses @regression', async ({ page }) => {
    await openAuditLog(page, { flags: { 'mock-audit-forbidden': '1' } })
    await expect(page.getByRole('heading', { name: 'You can’t open the audit log' })).toBeVisible()
  })

  test('the delete workspace dialog says what happens to the log @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await page.goto(`/${workspaceId}/workspace-management?section=danger`)
    await page.getByRole('button', { name: /Delete workspace/ }).first().click()
    await expect(page.getByRole('alertdialog').or(page.getByRole('dialog'))).toContainText('The audit log entries are kept on the server, but nobody can open them in Zentra.')
  })
})
