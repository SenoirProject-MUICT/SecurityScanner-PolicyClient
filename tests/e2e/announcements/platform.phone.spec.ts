import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { fakePlatformAdmin } from '../support/admin'
import { horizontalOverflow } from '../support/app'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Platform announcements run against the mock client.')
test.use({ locale: 'en-US', timezoneId: 'Asia/Bangkok' })

const FIXED_NOW = new Date('2027-01-18T03:00:00Z')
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

test('phone: the platform owner schedules an announcement with the shared picker @mobile @smoke', async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW)
  await seedPlatform(page, { owner: true, announcements: { items: [], totalUsers: 31 } })
  await openMockWorkspace(page, { path: '?settings=', shell: false })
  const dialog = settingsDialog(page)

  await dialog.getByRole('button', { name: 'Announcements', exact: true }).click()
  await expect(dialog.getByRole('heading', { level: 2, name: 'Announcements', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Write announcement' }).click()

  const writer = page.getByRole('dialog', { name: 'Write an announcement for everyone' })
  await expect(writer).toBeVisible()
  await writer.getByRole('radio', { name: /^Important/ }).check()
  await writer.getByLabel('Headline').fill('Phone maintenance notice')
  await writer.getByRole('button', { name: /^Starts: / }).click()
  const panel = picker(page)
  await expect(panel).toBeVisible()
  await pickDay(panel, 3)
  await panel.getByRole('button', { name: 'Done' }).click()
  await expect(panel).toBeHidden()
  await writer.getByRole('button', { name: 'Continue' }).click()

  const confirm = page.getByRole('dialog', { name: 'Show this to everyone?' })
  await expect(confirm).toContainText('has to confirm “Phone maintenance notice”')
  await confirm.getByRole('button', { name: 'Schedule' }).click()
  await expect(dialog.getByRole('region', { name: 'Scheduled' }).getByRole('heading', { name: 'Phone maintenance notice' })).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
})

test('phone: a non-platform-owner never sees Announcements in Settings @mobile @smoke', async ({ page }) => {
  await fakePlatformAdmin(page, { isPlatformOwner: false })
  await openMockWorkspace(page, { path: '?settings=admin-announcements', shell: false })
  const dialog = settingsDialog(page)
  await expect(dialog.getByText('Administration', { exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Announcements', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('heading', { level: 2, name: 'Account', exact: true })).toBeVisible()
})
