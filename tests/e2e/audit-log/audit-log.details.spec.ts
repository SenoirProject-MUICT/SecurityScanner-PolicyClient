import { expect, test } from '../support/fixtures'
import { NOW, auditEntry, entryItem, openAuditLog, people, row, searchBox, story } from '../support/audit-log'

test.skip(({ mode }) => mode !== 'mock', 'The server side of the audit log is tested with the backend; these run against the mock client.')
test.use({ timezoneId: 'Asia/Bangkok' })
test.beforeEach(({ page }) => page.clock.setFixedTime(NOW))

const roleChange = /Owen Hart changed Priya Nair’s role/
const decision = /Mina Sato marked the scan of payments-api #214 as risky/

test.describe('Audit log entry details', () => {
  test('offers to open a repository only while it is linked @regression', async ({ page }) => {
    const change = (id: string, name: string) => auditEntry({ id, at: `2026-12-26T07:0${id}:00Z`, action: 'scanner.trust_changed', label: `acme/${name}`, targetId: `repo-${name}`, details: { before: { enabled: true }, after: { enabled: false } } })
    const { workspaceId } = await openAuditLog(page, { entries: [change('2', 'linked'), change('1', 'unlinked')] })
    await page.evaluate((workspaceId) => {
      const repository = (name: string, isLinked: boolean) => ({ id: `repo-${name}`, connectionId: 'c1', name, owner: 'acme', fullName: `acme/${name}`, isLinked })
      const connection = { id: 'c1', workspaceId, provider: 'github', installationId: 1, accountLogin: 'acme', status: 'active', connectedAt: '2026-12-01T00:00:00Z', lastSyncedAt: '2026-12-01T00:00:00Z', repositories: [repository('linked', true), repository('unlinked', false)] }
      localStorage.setItem('policy-desk.repositories.v2', JSON.stringify({ [workspaceId]: { connection, requests: [] } }))
    }, workspaceId)
    await page.reload()

    const linked = /for acme\/linked/
    const unlinked = /for acme\/unlinked/
    await row(page, linked).click()
    await row(page, unlinked).click()
    await expect(entryItem(page, linked).getByRole('link', { name: 'Open repository' })).toBeVisible()
    await expect(entryItem(page, unlinked).getByRole('button', { name: /All entries about/ })).toBeVisible()
    await expect(entryItem(page, unlinked).getByRole('link', { name: 'Open repository' })).toHaveCount(0)
  })

  test('says in plain words that submitting took a policy out of force @regression', async ({ page }) => {
    const details = { version: 2, before: { status: 'active' }, after: { status: 'pending' } }
    await openAuditLog(page, { entries: [auditEntry({ id: '1900', at: '2026-12-26T07:00:00Z', action: 'policy.submitted', label: 'No secrets', details })] })
    const sentence = /submitted No secrets for approval/
    await row(page, sentence).click()
    const item = entryItem(page, sentence)
    await expect(item.getByText('Submitting it took this policy out of force.')).toBeVisible()
    await expect(item.getByText('Changed from Active to Pending')).toBeAttached()
  })

  test('opens under its sentence with the values, who, when and the number @smoke @regression', async ({ page }) => {
    await openAuditLog(page)
    await row(page, roleChange).click()
    await expect(row(page, roleChange)).toHaveAttribute('aria-expanded', 'true')
    const item = entryItem(page, roleChange)
    await expect(item.getByText('Changed from Reviewer to Security admin')).toBeAttached()
    await expect(item.getByRole('definition').filter({ hasText: 'Owner at the time' })).toContainText('Owen Hart')
    await expect(item.getByRole('definition').filter({ hasText: 'UTC' })).toContainText('Saturday 26 December 2026, 14:05:41 GMT+7 (07:05:41 UTC)')
    await expect(item.getByRole('definition').filter({ hasText: /^1839/ })).toBeVisible()
    await expect(item.getByText('Succeeded')).toBeVisible()

    // A second entry can be open beside it, to compare.
    await row(page, decision).click()
    const review = entryItem(page, decision)
    await expect(review.getByText('Prompt injection, Data leak')).toBeVisible()
    await expect(review.getByText('The written reason and the scanned text are in the review, not in the log.')).toBeVisible()
    await expect(row(page, roleChange)).toHaveAttribute('aria-expanded', 'true')
    await row(page, roleChange).click()
    await expect(row(page, roleChange)).toHaveAttribute('aria-expanded', 'false')
    await expect(item.getByText('Entry number')).toHaveCount(0)
  })

  test('tells two people with one name apart, and says why numbers have gaps @regression', async ({ page }) => {
    await openAuditLog(page)
    await row(page, roleChange).click()
    const item = entryItem(page, roleChange)
    await expect(item.getByRole('definition').filter({ hasText: 'Owner at the time' })).toContainText('Person ID actor-owen')
    await expect(item.getByRole('definition').filter({ hasText: '1839' })).toContainText('Numbers are shared by all workspaces, so gaps are normal.')
    // Only a person has an ID to show.
    await row(page, /GitHub restored/).click()
    await expect(entryItem(page, /GitHub restored/).getByText(/Person ID/)).toHaveCount(0)
  })

  test('says how a change at GitHub ended, and who did what no person did @regression', async ({ page }) => {
    await openAuditLog(page, { entries: [
      ...story(),
      auditEntry({ id: '1500', at: '2026-12-17T03:00:00Z', action: 'member.disabled', label: 'Lena Fischer', actor: people.unknown }),
    ] })
    // Only a person has a role to show.
    for (const [name, text, hasRole] of [
      [/tried to merge/, 'Failed. GitHub did not make this change.', true],
      [/asked GitHub to merge/, 'Result unknown. Zentra asked GitHub but has no record of the answer. Check the pull request.', true],
      [/GitHub restored/, 'GitHub, automatically. No person in Zentra did this.', false],
      [/Zentra started/, 'Zentra, automatically. No person did this.', false],
      [/Someone unknown disabled/, 'Unknown. Zentra saw the change but could not tell who made it.', false],
    ] as const) {
      await row(page, name).click()
      await expect(entryItem(page, name).getByText(text)).toBeVisible()
      await expect(entryItem(page, name).getByText('at the time')).toHaveCount(hasRole ? 1 : 0)
    }
  })

  test('searches for everything about one thing @regression', async ({ page }) => {
    await openAuditLog(page)
    await row(page, roleChange).click()
    await page.getByRole('button', { name: 'All entries about Priya Nair' }).click()
    await expect(searchBox(page)).toHaveValue('Priya Nair')
    await expect(page).toHaveURL(/q=Priya\+Nair/)
    await expect(page.getByRole('listitem').filter({ has: page.locator('[aria-expanded]') })).toHaveCount(1)
  })

  test('links to the thing only while it exists, and into settings only for who may open them @regression', async ({ page }) => {
    const entries = [
      auditEntry({ id: '4', at: '2026-12-26T07:30:00Z', action: 'policy.approved', label: 'Kept policy', targetId: 'p-kept' }),
      auditEntry({ id: '3', at: '2026-12-26T07:20:00Z', action: 'policy.edited', label: 'Gone policy', targetId: 'p-gone' }),
      auditEntry({ id: '2', at: '2026-12-26T07:10:00Z', action: 'member.disabled', label: 'Lena Fischer', actor: people.owen }),
      auditEntry({ id: '1', at: '2026-12-26T07:00:00Z', action: 'training.retention_changed', details: { before: { days: 90 }, after: { days: 30 } } }),
    ]
    const { workspaceId, user } = await openAuditLog(page, { entries, role: 'security_admin' })
    await page.evaluate(({ workspaceId, userId }) => {
      const now = new Date().toISOString()
      localStorage.setItem('policy-desk.policies.v2', JSON.stringify([{ id: 'p-kept', workspaceId, name: 'Kept policy', description: '', labels: [], status: 'draft', effectiveFrom: null, effectiveUntil: null, ownerId: userId, createdBy: 'Alex Admin', createdAt: now, updatedAt: now, version: 1, submittedBy: null, submittedAt: null }]))
    }, { workspaceId, userId: user.id })
    await page.reload()

    await row(page, /approved Kept policy/).click()
    await expect(entryItem(page, /approved Kept policy/).getByRole('link', { name: 'Open policy' })).toHaveAttribute('href', `/${workspaceId}/policies/p-kept`)
    await row(page, /edited Gone policy/).click()
    await expect(entryItem(page, /edited Gone policy/).getByText('Entry number')).toBeVisible()
    await expect(entryItem(page, /edited Gone policy/).getByRole('link')).toHaveCount(0)
    // A security admin has no way into Workspace settings, except the retention setting they can already open.
    await row(page, /disabled Lena Fischer/).click()
    await expect(entryItem(page, /disabled Lena Fischer/).getByRole('link')).toHaveCount(0)
    await row(page, /file text is kept/).click()
    await expect(entryItem(page, /file text is kept/).getByRole('link', { name: 'Open retention settings' })).toBeVisible()
  })

  test('copies a link to the entry @regression', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const { workspaceId } = await openAuditLog(page)
    await row(page, roleChange).click()
    await entryItem(page, roleChange).getByRole('button', { name: 'Copy link to this entry' }).click()
    await expect(page.getByText('Link copied')).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${new URL(page.url()).origin}/${workspaceId}/audit-log?entry=1839`)
  })
})
