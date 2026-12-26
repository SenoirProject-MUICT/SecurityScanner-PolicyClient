import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { NOW, auditEntry, countLine, downloadButton, filterSheet, openAuditLog, row, setFlag } from '../support/audit-log'

test.skip(({ mode }) => mode !== 'mock', 'The server side of the audit log is tested with the backend; these run against the mock client.')
test.use({ timezoneId: 'Asia/Bangkok' })
test.beforeEach(({ page }) => page.clock.setFixedTime(NOW))

const box = (page: Page, name: string | RegExp = /^Download/) => page.getByRole('dialog', { name })
const confirm = (page: Page) => page.getByRole('button', { name: 'Download CSV' })

test.describe('Audit log download', () => {
  test('says what the file will hold, then downloads it and records that @smoke @regression', async ({ page }) => {
    await openAuditLog(page, { query: '?category=pull_requests&range=7d' })
    await expect(countLine(page)).toHaveText('2 entries')
    await downloadButton(page).click()
    const dialog = box(page, 'Download 2 entries')
    await expect(dialog).toContainText('A CSV file of every entry that matches: Last 7 days, Pull requests. Older entries that are not on screen are included.')
    await expect(dialog).toContainText('Downloads made in Zentra are recorded.')
    const [file] = await Promise.all([page.waitForEvent('download'), confirm(page).click()])
    expect(file.suggestedFilename()).toBe('zentra-audit-log-2026-12-26.csv')
    const csv = await readFile(await file.path(), 'utf8')
    expect(csv.split('\r\n')[0]).toBe('"UTC time","person","person ID","role","kind","action","outcome","target","target ID","before","after","details","entry ID"')
    expect(csv).toContain('skills-library #91')
    expect(csv).toContain('"actor-mina"')
    expect(csv).not.toContain('Priya Nair')
    await expect(page.getByText('Audit log downloaded')).toBeVisible()
    await expect(dialog).toBeHidden()
    await expect(downloadButton(page)).toBeFocused()
    await page.goto(page.url().split('?')[0])
    await expect(row(page, /downloaded 2 entries from the audit log/)).toBeVisible()
  })

  test('puts the new entry on top without reloading @regression', async ({ page }) => {
    await openAuditLog(page)
    await downloadButton(page).click()
    await expect(box(page, 'Download 8 entries')).toContainText('A CSV file of every entry in this log.')
    await Promise.all([page.waitForEvent('download'), confirm(page).click()])
    await expect(page.getByRole('region', { name: /Today/ }).getByRole('listitem').first()).toContainText('Alex Admin downloaded 8 entries from the audit log')
    await expect(countLine(page)).toHaveText('9 entries')
  })

  test('keeps the box open with Try again when the file cannot be made @regression', async ({ page }) => {
    await openAuditLog(page, { flags: { 'mock-fail:audit-log-download': '1' } })
    await downloadButton(page).click()
    await confirm(page).click()
    await expect(box(page).getByRole('alert')).toContainText('The file couldn’t be prepared. Nothing was downloaded.')
    await setFlag(page, 'mock-fail:audit-log-download', null)
    await Promise.all([page.waitForEvent('download'), box(page).getByRole('button', { name: 'Try again' }).click()])
    await expect(page.getByText('Audit log downloaded')).toBeVisible()
  })

  test('says when to try again after too many downloads @regression', async ({ page }) => {
    await openAuditLog(page, { flags: { 'mock-audit-rate-limit': '150' } })
    await downloadButton(page).click()
    await confirm(page).click()
    await expect(box(page).getByRole('alert')).toContainText('You can download again in 3 minutes.')
  })

  test('says when the file was cut short, and can try again @regression', async ({ page }) => {
    await openAuditLog(page, { flags: { 'mock-audit-cut-short': '1' } })
    await downloadButton(page).click()
    await confirm(page).click()
    await expect(box(page).getByRole('alert')).toHaveText('The audit log download was cut short. Try again.')
    await setFlag(page, 'mock-audit-cut-short', null)
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Try again' }).click()])
    expect(file.suggestedFilename()).toBe('zentra-audit-log-2026-12-26.csv')
  })

  test('offers no file above 50,000 entries, only narrower filters @regression', async ({ page }) => {
    await openAuditLog(page, { flags: { 'mock-audit-over-limit': '1' } })
    await downloadButton(page).click()
    const dialog = box(page, 'Too many entries for one file')
    await expect(dialog).toContainText('More than 50,000 entries match. One file holds up to 50,000.')
    await expect(dialog).toContainText('Choose a shorter time range or add a filter.')
    await expect(confirm(page)).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Change filters' }).click()
    await expect(filterSheet(page)).toBeVisible()
  })

  test('waits for the count before it offers the download @regression', async ({ page }) => {
    await openAuditLog(page, { flags: { 'mock-delay:audit-log-count': '60000' } })
    await downloadButton(page).click()
    await expect(box(page)).toContainText('Counting entries…')
    await expect(confirm(page)).toBeDisabled()
  })

  test('still allows the download when counting fails @regression', async ({ page }) => {
    await openAuditLog(page, { flags: { 'mock-fail:audit-log-count': '1' } })
    await downloadButton(page).click()
    await expect(box(page, 'Download these entries')).toContainText('Couldn’t count the entries')
    await Promise.all([page.waitForEvent('download'), confirm(page).click()])
  })

  test('has nothing to download when nothing matches @regression', async ({ page }) => {
    await openAuditLog(page, { query: '?q=zzzz', entries: [auditEntry({ id: '1', at: '2026-12-26T07:00:00Z', action: 'label.created', label: 'a' })] })
    await expect(page.getByRole('heading', { name: 'No entries match' })).toBeVisible()
    await expect(downloadButton(page)).toBeDisabled()
  })
})
