import { expect, test } from '../support/fixtures'
import { NOW, auditEntry, chip, countLine, downloadButton, filtersButton, openAuditLog, row, setFlag, story } from '../support/audit-log'

test.skip(({ mode }) => mode !== 'mock', 'The server side of the audit log is tested with the backend; these run against the mock client.')
test.use({ timezoneId: 'Asia/Bangkok' })
test.beforeEach(({ page }) => page.clock.setFixedTime(NOW))

test.describe('Audit log links', () => {
  test('a link to one entry shows only it, already open @smoke @regression', async ({ page }) => {
    await openAuditLog(page, { query: '?entry=1839' })
    await expect(row(page, /changed Priya Nair’s role/)).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('[aria-expanded]').filter({ hasText: 'approved' })).toHaveCount(0)
    await expect(countLine(page)).toHaveText('1 entry')
    await expect(chip(page, 'Entry 1839')).toBeVisible()
    await expect(filtersButton(page)).toHaveAccessibleName('Filters 1')
    await page.getByRole('button', { name: 'Show the whole log' }).click()
    await expect(countLine(page)).toHaveText('8 entries')
    await expect(page).not.toHaveURL(/entry=/)
  })

  test('a link made before a change at GitHub ended shows how it ended @regression', async ({ page }) => {
    // The server answers the "started" number with the entry that finished it.
    const outcome = auditEntry({ id: '1790', at: '2026-12-25T08:05:58Z', action: 'pull_request.merged', label: 'skills-library #88', details: { method: 'merge' } })
    await openAuditLog(page, { entries: [{ ...outcome, finishes: '1786' }, ...story()], query: '?entry=1786' })
    await expect(row(page, /Mina Sato merged skills-library #88/)).toHaveAttribute('aria-expanded', 'true')
    await expect(chip(page, 'Entry 1790')).toBeVisible()
    await expect(countLine(page)).toHaveText('1 entry')
  })

  // The server has other addresses beside the entry's, and reading /download writes to the log.
  for (const value of ['download', 'count', 'people', '..%2F..%2Fapi-keys']) {
    test(`never asks the server for an entry called ${value} @regression`, async ({ page }) => {
      // A request would fail and say so; nothing is asked, so the page says the entry is not here.
      await openAuditLog(page, { query: `?entry=${value}`, flags: { 'mock-fail:audit-log-entry': '1' } })
      await expect(page.getByRole('heading', { name: 'This entry isn’t in this log' })).toBeVisible()
      await expect(downloadButton(page)).toBeDisabled()
    })
  }

  test('says when the entry is not in this log @regression', async ({ page }) => {
    await openAuditLog(page, { query: '?entry=999999' })
    await expect(page.getByRole('heading', { name: 'This entry isn’t in this log' })).toBeVisible()
    await page.getByRole('button', { name: 'Show the whole log' }).click()
    await expect(countLine(page)).toHaveText('8 entries')
  })

  test('a failed link load can be tried again @regression', async ({ page }) => {
    await openAuditLog(page, { query: '?entry=1839', flags: { 'mock-fail:audit-log-entry': '1' } })
    await expect(page.getByRole('heading', { name: 'Couldn’t load the audit log' })).toBeVisible()
    await setFlag(page, 'mock-fail:audit-log-entry', null)
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(row(page, /changed Priya Nair’s role/)).toBeVisible()
  })

  test('the address carries the filters and the search @regression', async ({ page }) => {
    await openAuditLog(page, { query: '?category=pull_requests&actor_id=actor-mina&q=skills' })
    await expect(countLine(page)).toHaveText('2 entries')
    await expect(chip(page, 'Pull requests')).toBeVisible()
    await expect(chip(page, 'Mina Sato')).toBeVisible()
    await expect(page.getByRole('searchbox', { name: 'Search what was changed' })).toHaveValue('skills')
    await expect(page.getByText('No older entries match.')).toBeVisible()
  })
})
