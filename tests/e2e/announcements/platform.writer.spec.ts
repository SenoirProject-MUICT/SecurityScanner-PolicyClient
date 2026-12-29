import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { announcementItem } from '../support/announcements'
import { fakePlatformAdmin } from '../support/admin'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog, settingsTab, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Platform announcements run against the mock client.')
test.use({ locale: 'en-US', timezoneId: 'Asia/Bangkok' })

const FIXED_NOW = new Date('2027-01-18T03:00:00Z')

/** The shared DateTimePicker popover on desktop, or its bottom sheet on a phone. */
const picker = (page: Page) => page.getByRole('dialog', { name: 'Choose date and time' })

function dayName(month: string, day: number) {
  const suffix = day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'
  return new RegExp(`${month} ${day}${suffix}`)
}

async function pickDay(panel: Locator, offsetDays: number) {
  const target = new Date(FIXED_NOW.getTime() + offsetDays * 86_400_000)
  const month = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'Asia/Bangkok' }).format(target)
  const day = Number(new Intl.DateTimeFormat('en-US', { day: 'numeric', timeZone: 'Asia/Bangkok' }).format(target))
  await panel.getByRole('button', { name: dayName(month, day) }).click()
}

async function withPicker(page: Page, trigger: Locator, inside: (panel: Locator) => Promise<void>) {
  await trigger.click()
  const panel = picker(page)
  await expect(panel).toBeVisible()
  await inside(panel)
  await panel.getByRole('button', { name: 'Done' }).click()
  await expect(panel).toBeHidden()
}

const storedAnnouncements = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('zentra.mock.platform.announcements') ?? '{}') as {
    items?: Array<Record<string, unknown>>
    totalUsers?: number
    confirmed?: Record<string, number>
  })

test('the platform owner publishes a Normal announcement for every workspace @smoke', async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW)
  await seedPlatform(page, { owner: true, announcements: { items: [], totalUsers: 31 } })
  await openMockWorkspace(page, { path: '?settings=admin-announcements', shell: false })
  const dialog = settingsDialog(page)

  await expect(dialog.getByRole('heading', { level: 2, name: 'Announcements', exact: true })).toBeVisible()
  await expect(dialog.getByText('Tell everyone in every workspace something.')).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'No announcements yet' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Write announcement' }).click()

  const writer = page.getByRole('dialog', { name: 'Write an announcement for everyone' })
  await expect(writer).toBeVisible()
  await expect(writer.getByRole('radio', { name: /^Normal/ })).toBeChecked()
  await writer.getByLabel('Headline').fill('Zentra 1.8.0 is installed')
  await writer.getByLabel('Details').fill('The audit log is new.')
  await expect(writer.getByRole('region', { name: 'Preview' })).toContainText('Zentra 1.8.0 is installed')
  await writer.getByRole('button', { name: 'Continue' }).click()

  const confirm = page.getByRole('dialog', { name: 'Show this to everyone?' })
  await expect(confirm).toBeVisible()
  await expect(confirm).toContainText('Everyone in every workspace sees “Zentra 1.8.0 is installed”, from Jan 18, 10:00.')
  await confirm.getByRole('button', { name: 'Publish' }).click()

  await expect(writer).toHaveCount(0)
  const showing = dialog.getByRole('region', { name: 'Showing' })
  await expect(showing.getByRole('heading', { name: 'Zentra 1.8.0 is installed' })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: 'Your announcement is showing' })).toBeVisible()
  await expect(dialog.getByText(/This only informs\. To close Zentra, turn on/)).toBeVisible()

  const stored = await storedAnnouncements(page)
  expect(stored.items).toHaveLength(1)
  expect(stored.items?.[0]).toMatchObject({
    scope: 'platform',
    workspaceId: null,
    level: 'normal',
    headline: 'Zentra 1.8.0 is installed',
    details: 'The audit log is new.',
    state: 'active',
  })

  await dialog.getByRole('button', { name: 'Maintenance mode' }).click()
  await expect(dialog.getByRole('heading', { level: 2, name: 'Maintenance', exact: true })).toBeVisible()
})

test('the platform owner edits, views numbers, ends, reuses and deletes announcements @regression', async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW)
  await seedPlatform(page, {
    owner: true,
    announcements: {
      totalUsers: 31,
      confirmed: { 'platform-active': 19 },
      items: [
        announcementItem('platform-active', {
          scope: 'platform', workspaceId: null, level: 'important',
          headline: 'Zentra is down for maintenance on Saturday',
          details: 'Save your work before 20:00. You can sign in again at 21:00.',
          createdByName: 'Maya Chen',
          startsAt: '2027-01-18T02:00:00.000Z', endsAt: '2027-01-22T14:00:00.000Z',
        }),
        announcementItem('platform-ended', {
          scope: 'platform', workspaceId: null, level: 'normal',
          headline: 'Zentra 1.8.0 is installed', details: 'The audit log is new.',
          createdByName: 'Maya Chen',
          startsAt: '2026-12-12T03:00:00.000Z', endsAt: '2026-12-19T03:00:00.000Z',
          endedAt: '2026-12-19T03:00:00.000Z', needsAcknowledgement: false,
        }),
      ],
    },
  })
  await openMockWorkspace(page, { path: '?settings=admin-announcements', shell: false })
  const dialog = settingsDialog(page)

  const showing = dialog.getByRole('region', { name: 'Showing' })
  const ended = dialog.getByRole('region', { name: 'Ended' })
  await expect(showing.getByRole('heading', { name: 'Zentra is down for maintenance on Saturday' })).toBeVisible()
  await expect(showing).toContainText('Important')
  await expect(showing).toContainText('Until Jan 22, 21:00')
  await expect(ended.getByRole('heading', { name: 'Zentra 1.8.0 is installed' })).toBeVisible()
  await expect(ended).toContainText('Dec 12 to 19')

  await showing.getByRole('button', { name: '19 of 31 confirmed' }).click()
  const numbers = page.getByRole('dialog', { name: '19 of 31 confirmed' })
  await expect(numbers).toBeVisible()
  await expect(numbers.getByText('Only numbers are shown. You can’t see who confirmed.')).toBeVisible()
  await expect(numbers.getByRole('listitem')).toHaveCount(2)
  await expect(numbers.getByRole('listitem').filter({ hasText: 'Confirmed' })).toContainText('19')
  await expect(numbers.getByRole('listitem').filter({ hasText: 'Not yet' })).toContainText('12')
  await numbers.getByRole('button', { name: 'Close' }).last().click()
  await expect(numbers).toHaveCount(0)

  // An ordinary edit keeps the confirmations of the current version.
  await showing.getByRole('button', { name: 'Edit' }).click()
  let writer = page.getByRole('dialog', { name: 'Edit announcement' })
  await expect(writer.getByLabel('Headline')).toHaveValue('Zentra is down for maintenance on Saturday')
  await writer.getByLabel('Headline').fill('Zentra is down on Saturday evening')
  await writer.getByRole('button', { name: 'Save changes' }).click()
  await expect(writer).toHaveCount(0)
  await expect(showing.getByRole('heading', { name: 'Zentra is down on Saturday evening' })).toBeVisible()
  await expect(showing.getByRole('button', { name: '19 of 31 confirmed' })).toBeVisible()
  let edited = (await storedAnnouncements(page)).items?.find((item) => item.id === 'platform-active')
  expect(edited).toMatchObject({ headline: 'Zentra is down on Saturday evening', version: 1 })

  // Asking everyone to confirm again starts a new version with no confirmations yet.
  await showing.getByRole('button', { name: 'Edit' }).click()
  writer = page.getByRole('dialog', { name: 'Edit announcement' })
  await writer.getByLabel('Headline').fill('Zentra is down on Saturday night')
  await writer.getByLabel('Ask everyone to confirm again').check()
  await writer.getByRole('button', { name: 'Save changes' }).click()
  await expect(writer).toHaveCount(0)
  await expect(showing.getByRole('heading', { name: 'Zentra is down on Saturday night' })).toBeVisible()
  await expect(showing.getByRole('button', { name: '0 of 31 confirmed' })).toBeVisible()
  edited = (await storedAnnouncements(page)).items?.find((item) => item.id === 'platform-active')
  expect(edited).toMatchObject({ headline: 'Zentra is down on Saturday night', version: 2 })
  expect((await storedAnnouncements(page)).confirmed?.['platform-active'] ?? 0).toBe(0)

  await showing.getByRole('button', { name: 'End now' }).click()
  const endDialog = page.getByRole('dialog', { name: 'End announcement now?' })
  await expect(endDialog).toContainText('will stop showing everywhere and stay in the history.')
  await endDialog.getByRole('button', { name: 'End now' }).click()
  await expect(showing).toHaveCount(0)
  await expect(ended.getByRole('heading', { name: 'Zentra is down on Saturday night' })).toBeVisible()

  const oldEnded = ended.getByRole('listitem').filter({ hasText: 'Zentra 1.8.0 is installed' })
  await oldEnded.getByRole('button', { name: 'Use again' }).click()
  const reuse = page.getByRole('dialog', { name: 'Write an announcement for everyone' })
  await expect(reuse.getByLabel('Headline')).toHaveValue('Zentra 1.8.0 is installed')
  await reuse.getByRole('button', { name: 'Cancel' }).click()
  await expect(reuse).toHaveCount(0)

  await oldEnded.getByRole('button', { name: /More actions for Zentra 1\.8\.0 is installed/ }).click()
  await page.getByRole('menuitem', { name: 'Delete…' }).click()
  const deleteDialog = page.getByRole('dialog', { name: 'Delete this announcement?' })
  await expect(deleteDialog).toContainText('disappears for everyone in every workspace')
  await deleteDialog.getByRole('button', { name: 'Delete announcement' }).click()
  await expect(ended.getByRole('heading', { name: 'Zentra 1.8.0 is installed' })).toHaveCount(0)
  expect((await storedAnnouncements(page)).items?.map((item) => item.id)).toEqual(['platform-active'])
})

test('the platform owner schedules an Important announcement with the shared date and time picker @regression', async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW)
  await seedPlatform(page, { owner: true, announcements: { items: [], totalUsers: 31 } })
  await openMockWorkspace(page, { path: '?settings=admin-announcements', shell: false })
  const dialog = settingsDialog(page)

  await dialog.getByRole('button', { name: 'Write announcement' }).click()
  const writer = page.getByRole('dialog', { name: 'Write an announcement for everyone' })
  await writer.getByRole('radio', { name: /^Important/ }).check()
  await writer.getByLabel('Headline').fill('Access review starts')
  await withPicker(page, writer.getByRole('button', { name: /^Starts: / }), async (panel) => {
    await pickDay(panel, 3)
  })
  await expect(writer.getByRole('button', { name: /^Starts: Jan 21, 2027/ })).toBeVisible()
  await writer.getByRole('button', { name: 'Continue' }).click()

  const confirm = page.getByRole('dialog', { name: 'Show this to everyone?' })
  await expect(confirm).toContainText('Everyone in every workspace has to confirm “Access review starts”, from Jan 21, 10:00.')
  await confirm.getByRole('button', { name: 'Schedule' }).click()
  await expect(writer).toHaveCount(0)
  await expect(confirm).toHaveCount(0)

  const scheduled = dialog.getByRole('region', { name: 'Scheduled' })
  await expect(scheduled.getByRole('heading', { name: 'Access review starts' })).toBeVisible()
  await expect(scheduled).toContainText('Important')
  expect((await storedAnnouncements(page)).items?.[0]).toMatchObject({ level: 'important', state: 'scheduled' })

  await scheduled.getByRole('button', { name: /More actions for Access review starts/ }).click()
  await page.getByRole('menuitem', { name: 'End now' }).click()
  const endDialog = page.getByRole('dialog', { name: 'End announcement now?' })
  await endDialog.getByRole('button', { name: 'End now' }).click()
  await expect(scheduled).toHaveCount(0)
  const ended = dialog.getByRole('region', { name: 'Ended' })
  await expect(ended.getByRole('heading', { name: 'Access review starts' })).toBeVisible()
  const cancelled = ended.getByRole('listitem').filter({ hasText: 'Access review starts' })
  await expect(cancelled).toContainText('Cancelled Jan 18')
  await expect(cancelled).not.toContainText('Jan 21 to')
})

test('a scheduled start that passes while confirming needs an explicit Publish @regression', async ({ page }) => {
  await page.clock.install({ time: FIXED_NOW })
  await seedPlatform(page, { owner: true, announcements: { items: [], totalUsers: 31 } })
  await openMockWorkspace(page, { path: '?settings=admin-announcements', shell: false })
  const dialog = settingsDialog(page)

  await dialog.getByRole('button', { name: 'Write announcement' }).click()
  const writer = page.getByRole('dialog', { name: 'Write an announcement for everyone' })
  await writer.getByRole('radio', { name: /^Important/ }).check()
  await writer.getByLabel('Headline').fill('Short notice')
  await writer.getByRole('button', { name: /^Starts: / }).click()
  const panel = picker(page)
  await expect(panel).toBeVisible()
  await panel.getByRole('textbox', { name: /Time/ }).fill('10:05')
  await panel.getByRole('button', { name: 'Done' }).click()
  await expect(panel).toBeHidden()
  await expect(writer.getByRole('button', { name: /^Starts: Jan 18, 2027 · 10:05/ })).toBeVisible()

  await writer.getByRole('button', { name: 'Continue' }).click()
  const confirm = page.getByRole('dialog', { name: 'Show this to everyone?' })
  await expect(confirm).toContainText('from Jan 18, 10:05.')
  await expect(confirm.getByRole('button', { name: 'Schedule' })).toBeVisible()
  await page.clock.fastForward(6 * 60_000)
  await confirm.getByRole('button', { name: 'Schedule' }).click()

  await expect(confirm).toBeVisible()
  await expect(confirm).toContainText('The start time for “Short notice” has passed.')
  expect((await storedAnnouncements(page)).items ?? []).toHaveLength(0)
  await confirm.getByRole('button', { name: 'Publish' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(writer).toHaveCount(0)
  await expect(dialog.getByRole('region', { name: 'Showing' }).getByRole('heading', { name: 'Short notice' })).toBeVisible()
})

test('a window that ends while confirming returns to the form instead of sending @regression', async ({ page }) => {
  await page.clock.install({ time: FIXED_NOW })
  await seedPlatform(page, { owner: true, announcements: { items: [], totalUsers: 31 } })
  await openMockWorkspace(page, { path: '?settings=admin-announcements', shell: false })
  const dialog = settingsDialog(page)

  await dialog.getByRole('button', { name: 'Write announcement' }).click()
  const writer = page.getByRole('dialog', { name: 'Write an announcement for everyone' })
  await writer.getByLabel('Headline').fill('Too late')
  await writer.getByRole('button', { name: /^Starts: / }).click()
  let panel = picker(page)
  await expect(panel).toBeVisible()
  await panel.getByRole('textbox', { name: /Time/ }).fill('10:05')
  await panel.getByRole('button', { name: 'Done' }).click()
  await expect(panel).toBeHidden()
  await writer.getByRole('button', { name: /^Ends: / }).click()
  panel = picker(page)
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: /January 18th/ }).click()
  await panel.getByRole('textbox', { name: /Time/ }).fill('10:06')
  await panel.getByRole('button', { name: 'Done' }).click()
  await expect(panel).toBeHidden()
  await expect(writer.getByRole('button', { name: /^Ends: Jan 18, 2027 · 10:06/ })).toBeVisible()

  await writer.getByRole('button', { name: 'Continue' }).click()
  const confirm = page.getByRole('dialog', { name: 'Show this to everyone?' })
  await expect(confirm).toBeVisible()
  await page.clock.fastForward(7 * 60_000)
  await confirm.getByRole('button', { name: 'Schedule' }).click()

  await expect(confirm).toHaveCount(0)
  await expect(writer).toBeVisible()
  await expect(writer.getByRole('alert')).toContainText('The end must be in the future.')
  expect((await storedAnnouncements(page)).items ?? []).toHaveLength(0)
})

test('the platform writer shows each problem under its field and focuses the first one @regression', async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW)
  await seedPlatform(page, { owner: true, announcements: { items: [], totalUsers: 31 } })
  await openMockWorkspace(page, { path: '?settings=admin-announcements', shell: false })
  const dialog = settingsDialog(page)
  await dialog.getByRole('button', { name: 'Write announcement' }).click()
  const writer = page.getByRole('dialog', { name: 'Write an announcement for everyone' })

  await writer.getByRole('button', { name: 'Continue' }).click()
  await expect(writer.getByRole('alert')).toContainText('Write a headline.')
  await expect(writer.getByLabel('Headline')).toBeFocused()
  await expect(page.getByRole('dialog', { name: 'Show this to everyone?' })).toHaveCount(0)

  await writer.getByLabel('Headline').fill('Something to know')
  await writer.getByLabel('Link (optional)').fill('http://example.test')
  await writer.getByRole('button', { name: 'Continue' }).click()
  await expect(writer.getByRole('alert')).toContainText('Use a full address that starts with https://')
  await expect(writer.getByLabel('Link (optional)')).toBeFocused()
  await expect((await storedAnnouncements(page)).items ?? []).toHaveLength(0)
})

test('a non-platform-owner never sees Announcements and a direct link falls back to Account @regression', async ({ page }) => {
  await fakePlatformAdmin(page, { isPlatformOwner: false })
  const { workspaceId } = await openMockWorkspace(page, { path: '?settings=admin-announcements', shell: false })

  await expect(settingsTabs(page)).not.toContainText('Administration')
  await expect(settingsTabs(page)).not.toContainText('Announcements')
  await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))
})

test('the platform owner sees the Announcements tab under Administration @smoke', async ({ page }) => {
  await fakePlatformAdmin(page, { isPlatformOwner: true })
  await page.route('**/api/v1/platform/announcements**', (route) => route.fulfill({ json: { items: [], canManage: true } }))
  await openMockWorkspace(page, { path: '?settings=account', shell: false })

  const tablist = settingsTabs(page)
  await expect(tablist.getByRole('tab', { name: 'Announcements', exact: true })).toBeVisible()
  await tablist.getByRole('tab', { name: 'Announcements', exact: true }).click()
  const dialog = settingsDialog(page)
  await expect(dialog.getByRole('heading', { level: 2, name: 'Announcements', exact: true })).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'No announcements yet' })).toBeVisible()
})

test('a 403 from the server shows the lost-access screen @regression', async ({ page }) => {
  await fakePlatformAdmin(page, { isPlatformOwner: true })
  await page.route('**/api/v1/platform/announcements**', (route) =>
    route.fulfill({ status: 403, json: { detail: 'Only the Platform owner can do this.' } }))
  await openMockWorkspace(page, { path: '?settings=admin-announcements', shell: false })
  const dialog = settingsDialog(page)
  await expect(dialog.getByRole('heading', { name: 'You’re no longer the platform owner' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Go to Account' })).toBeVisible()
})
