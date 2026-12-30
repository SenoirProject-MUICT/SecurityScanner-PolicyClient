import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { NOW, auditEntry, chip, countLine, filterSheet, filtersButton, openAuditLog, row, searchBox, story } from '../support/audit-log'

test.skip(({ mode }) => mode !== 'mock', 'The server side of the audit log is tested with the backend; these run against the mock client.')
test.use({ timezoneId: 'Asia/Bangkok' })
test.beforeEach(({ page }) => page.clock.setFixedTime(NOW))

async function apply(page: Page, choose: () => Promise<void>) {
  await filtersButton(page).click()
  await choose()
  await filterSheet(page).getByRole('button', { name: 'Apply filters' }).click()
  await expect(filterSheet(page)).toBeHidden()
}
const radio = (page: Page, name: string) => filterSheet(page).getByRole('radio', { name, exact: true })

const dateTrigger = (page: Page) => filterSheet(page).getByRole('button', {
  name: /^(Choose start and end dates|From |Through |\d{1,2} [A-Za-z]{3} \d{4} –)/,
})
const datePicker = (page: Page) => page.getByRole('dialog', { name: 'Choose dates' })

async function editDates(page: Page, dates: { from?: string; to?: string }) {
  await dateTrigger(page).click()
  const picker = datePicker(page)
  if (dates.from !== undefined) await picker.getByLabel('From', { exact: true }).fill(dates.from)
  if (dates.to !== undefined) await picker.getByLabel('To', { exact: true }).fill(dates.to)
  await picker.getByRole('button', { name: 'Done' }).click()
  await expect(picker).toBeHidden()
}

test.describe('Audit log filters', () => {
  test('lists a person who set no name, and filters by which person it is @regression', async ({ page }) => {
    const unnamed = auditEntry({ id: '1900', at: '2026-12-26T07:50:00Z', action: 'label.created', label: 'Draft', actor: { kind: 'user', id: 'actor-new', name: '', role: 'reviewer' } })
    await openAuditLog(page, { entries: [unnamed, ...story()] })
    await apply(page, () => radio(page, 'Unnamed member').check())
    await expect(countLine(page)).toHaveText('1 entry')
    await expect(chip(page, 'Unnamed member')).toBeVisible()
    await expect(page).toHaveURL(/actor_id=actor-new/)
    await expect(row(page, /Unnamed member created the label Draft/)).toBeVisible()
  })

  test('one kind, one person and one time range, each removable on its own @smoke @regression', async ({ page }) => {
    await openAuditLog(page)
    await apply(page, async () => {
      await radio(page, 'Last 7 days').check()
      await radio(page, 'Pull requests').check()
      await radio(page, 'Mina Sato').check()
    })
    await expect(countLine(page)).toHaveText('2 entries')
    await expect(filtersButton(page)).toHaveAccessibleName('Filters 3')
    await expect(page).toHaveURL(/category=pull_requests&actor_id=actor-mina&range=7d/)
    await expect(page.getByText('No older entries match.')).toBeVisible()

    await chip(page, 'Pull requests').click()
    await expect(countLine(page)).toHaveText('4 entries')
    await expect(chip(page, 'Mina Sato')).toBeVisible()
    await page.getByRole('button', { name: 'Clear all' }).click()
    await expect(countLine(page)).toHaveText('8 entries')
    await expect(page).toHaveURL(/\/audit-log$/)
  })

  test('lists people who have left, and nobody who is not a person @regression', async ({ page }) => {
    await openAuditLog(page)
    await filtersButton(page).click()
    const person = filterSheet(page).getByRole('group', { name: 'Person' })
    await expect(person.getByRole('radio')).toHaveCount(4)
    await expect(person.getByText('Includes people who have left the workspace.')).toBeVisible()
    await person.getByRole('searchbox', { name: 'Find a person' }).fill('jon')
    await expect(person.getByRole('radio', { name: 'Jonas Okafor' })).toBeVisible()
    await expect(person.getByRole('radio', { name: 'Owen Hart' })).toHaveCount(0)
  })

  test('searches names from two characters on @regression', async ({ page }) => {
    await openAuditLog(page)
    await expect(countLine(page)).toHaveText('8 entries')
    await searchBox(page).fill('s')
    await expect(page).toHaveURL(/q=s/)
    await expect(countLine(page)).toHaveText('8 entries')
    await searchBox(page).fill('skills')
    await expect(countLine(page)).toHaveText('3 entries')
    await searchBox(page).fill('nothing like this')
    await expect(page.getByRole('heading', { name: 'No entries match' })).toBeVisible()
    await expect(page.getByText('Search looks only at the names of what was changed. Try another name, or remove a filter.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await expect(searchBox(page)).toHaveValue('')
    await expect(countLine(page)).toHaveText('8 entries')
  })
})

test.describe('Audit log date range', () => {
  // Around midnight in Bangkok, which is 17:00 UTC.
  const entries = [
    auditEntry({ id: '3', at: '2026-12-25T17:00:00Z', action: 'label.created', label: 'at-midnight' }),
    auditEntry({ id: '2', at: '2026-12-25T16:59:59Z', action: 'label.created', label: 'before-midnight' }),
    auditEntry({ id: '1', at: '2026-12-17T10:00:00Z', action: 'label.created', label: 'last-week' }),
  ]

  test('Today starts at the reader’s midnight @regression', async ({ page }) => {
    await openAuditLog(page, { entries })
    await apply(page, () => radio(page, 'Today').check())
    await expect(countLine(page)).toHaveText('1 entry')
    await expect(row(page, /at-midnight/)).toBeVisible()
    await expect(chip(page, 'Today')).toBeVisible()
  })

  test('chosen days are both included, and one of them may be left out @regression', async ({ page }) => {
    await openAuditLog(page, { entries })
    await apply(page, async () => {
      await radio(page, 'Choose dates').check()
      await expect(filterSheet(page).getByText('Both days are included. You can fill in only one.')).toBeVisible()
      await editDates(page, { from: '2026-12-17', to: '2026-12-25' })
    })
    await expect(chip(page, '17 Dec to 25 Dec')).toBeVisible()
    await expect(countLine(page)).toHaveText('2 entries')
    await expect(row(page, /at-midnight/)).toHaveCount(0)

    await apply(page, () => editDates(page, { from: '' }))
    await expect(chip(page, 'Up to 25 Dec')).toBeVisible()
    await apply(page, () => editDates(page, { from: '2026-12-26', to: '' }))
    await expect(chip(page, 'From 26 Dec')).toBeVisible()
    await expect(countLine(page)).toHaveText('1 entry')
    await chip(page, 'From 26 Dec').click()
    await expect(countLine(page)).toHaveText('3 entries')
  })

  test('a To day before From keeps the sheet open and changes nothing @regression', async ({ page }) => {
    await openAuditLog(page, { entries })
    await filtersButton(page).click()
    await radio(page, 'Choose dates').check()
    await editDates(page, { from: '2026-12-24', to: '2026-12-18' })
    await expect(filterSheet(page).getByRole('alert')).toHaveCount(0)
    await filterSheet(page).getByRole('button', { name: 'Apply filters' }).click()
    await expect(filterSheet(page).getByRole('alert')).toHaveText('Choose a day on or after From.')
    await expect(dateTrigger(page)).toBeFocused()
    await expect(dateTrigger(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(dateTrigger(page)).toHaveAccessibleDescription('Choose a day on or after From.')
    await expect(page).toHaveURL(/\/audit-log$/)
    await editDates(page, { to: '2026-12-24' })
    await expect(filterSheet(page).getByRole('alert')).toHaveCount(0)
    await expect(dateTrigger(page)).not.toHaveAttribute('aria-invalid', 'true')
  })
})

test.describe('Audit log date range with daylight saving', () => {
  test.use({ timezoneId: 'America/New_York' })

  test('includes the whole day the clocks went forward @regression', async ({ page }) => {
    // 8 March 2026 in New York runs from 05:00 UTC to 04:00 UTC the next day.
    const at = (id: string, time: string, label: string) => auditEntry({ id, at: time, action: 'label.created', label })
    await openAuditLog(page, {
      entries: [at('4', '2026-03-09T04:00:00Z', 'next-day'), at('3', '2026-03-09T03:59:00Z', 'late'), at('2', '2026-03-08T05:00:00Z', 'early'), at('1', '2026-03-08T04:59:00Z', 'day-before')],
      query: '?range=custom&from=2026-03-08&to=2026-03-08',
    })
    await expect(countLine(page)).toHaveText('2 entries')
    await expect(row(page, /late/)).toBeVisible()
    await expect(row(page, /early/)).toBeVisible()
  })
})
