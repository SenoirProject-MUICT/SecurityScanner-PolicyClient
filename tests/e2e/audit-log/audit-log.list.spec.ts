import { expect, test } from '../support/fixtures'
import { NOW, auditEntry, countLine, entryItem, many, openAuditLog, people, row, seedEntries, story } from '../support/audit-log'

test.skip(({ mode }) => mode !== 'mock', 'The server side of the audit log is tested with the backend; these run against the mock client.')
test.use({ timezoneId: 'Asia/Bangkok' })
test.beforeEach(({ page }) => page.clock.setFixedTime(NOW))

test.describe('Audit log list', () => {
  test('lists changes newest first, grouped by day, in the reader’s time @smoke @regression', async ({ page }) => {
    await openAuditLog(page)
    await expect(page.getByRole('heading', { name: 'Audit log', level: 1 })).toBeVisible()
    await expect(page.getByText('Who changed what in this workspace, and when. Entries can’t be changed or deleted in Zentra.')).toBeVisible()
    await expect(page.getByRole('heading', { level: 2 })).toHaveText([/Today\s*26 December/, /Yesterday\s*25 December/, /Monday\s*21 December/, /Friday\s*18 December/])
    await expect(page.getByRole('region', { name: /Today/ }).getByRole('listitem')).toHaveCount(5)
    await expect(row(page, /Mina Sato approved Block secrets in skills/)).toContainText('14:32')
    await expect(row(page, /Mina Sato approved Block secrets in skills/)).toContainText('Policies')
    await expect(row(page, /Mina Sato tried to merge skills-library #91/)).toContainText('Failed')
    await expect(row(page, /Mina Sato asked GitHub to merge skills-library #88/)).toContainText('Outcome unknown')
    await expect(row(page, /GitHub restored the connection to fernwood-labs/)).toBeVisible()
    await expect(row(page, /Zentra started recording changes\. Earlier changes are not in this log/)).toBeVisible()
    await expect(countLine(page)).toHaveText('8 entries')
    await expect(page.getByText('Times in your time zone, GMT+7')).toBeVisible()
    // Nothing on this page changes or removes an entry.
    await expect(page.getByRole('checkbox')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /delete|remove entry|edit/i }).filter({ hasNotText: /deleted|removed|edited/ })).toHaveCount(0)
  })

  test('shows 50 at a time and then the older ones @regression', async ({ page }) => {
    await openAuditLog(page, { entries: many(60) })
    await expect(countLine(page)).toHaveText('Showing the latest 50 entries')
    await expect(page.getByRole('listitem').filter({ hasText: 'created the label' })).toHaveCount(50)
    await page.getByRole('button', { name: 'Show older entries' }).click()
    await expect(page.getByRole('listitem').filter({ hasText: 'created the label' })).toHaveCount(60)
    await expect(countLine(page)).toHaveText('60 entries')
    await expect(page.getByRole('button', { name: 'Show older entries' })).toHaveCount(0)
  })

  test('loads new entries when the window gets focus again @regression', async ({ page }) => {
    const { workspaceId } = await openAuditLog(page)
    await expect(countLine(page)).toHaveText('8 entries')
    await seedEntries(page, workspaceId, [auditEntry({ id: '1900', at: '2026-12-26T07:59:00Z', action: 'label.created', label: 'credentials' }), ...story()])
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
    await expect(row(page, /Mina Sato created the label credentials/)).toBeVisible()
    await expect(countLine(page)).toHaveText('9 entries')
  })

  test('shows an action from a newer server as a sentence, and server text as text @regression', async ({ page }) => {
    const hostile = '<img src=x onerror="window.__ran=1">'
    await openAuditLog(page, { entries: [
      auditEntry({ id: '2', at: '2026-12-26T07:00:00Z', action: 'workspace.teleported', label: hostile }),
      auditEntry({ id: '1', at: '2026-12-26T06:00:00Z', action: 'policy.approved', label: hostile, actor: { ...people.mina, name: '<b>Bold</b>' } }),
    ] })
    await expect(row(page, /Mina Sato · Workspace change:/)).toContainText(hostile)
    await expect(row(page, /<b>Bold<\/b> approved/)).toContainText(hostile)
    await row(page, /Mina Sato · Workspace change:/).click()
    await expect(entryItem(page, /Mina Sato · Workspace change:/).getByText('Succeeded')).toBeVisible()
    await expect(page.locator('.audit-page img')).toHaveCount(0)
    expect(await page.evaluate(() => '__ran' in window)).toBe(false)
  })

  test('is in the sidebar for the owner and a security admin @regression', async ({ page }) => {
    const { workspaceId } = await openAuditLog(page, { role: 'security_admin' })
    await page.goto(`/${workspaceId}`)
    const sidebar = page.locator('[data-sidebar="sidebar"]')
    await expect(sidebar.getByText('Workspace', { exact: true })).toBeVisible()
    await sidebar.getByRole('link', { name: 'Audit log' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/audit-log$`))
    await expect(page.getByRole('heading', { name: 'Audit log', level: 1 })).toBeVisible()
  })
})
