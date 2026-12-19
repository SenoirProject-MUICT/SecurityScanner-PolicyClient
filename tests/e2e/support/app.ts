import { expect, type Locator, type Page } from '@playwright/test'
import type { Team } from './fixtures'

/** Page objects for the parts of the app these tests drive, using roles and accessible names. */
export const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
export const reviewSwitch = (page: Page) => page.getByRole('switch', { name: 'Require approval' })
export const turnOffDialog = (page: Page) => page.getByRole('alertdialog', { name: 'Turn off policy review?' })
export const openPolicy = (page: Page, team: Team, policyId: string) => page.goto(`/${team.workspaceId}/policies/${policyId}`)

/** The "All policies" library, once its heading and cards have rendered. */
export async function openPolicies(page: Page, team: Team) {
  await page.goto(`/${team.workspaceId}/policies`)
  await expect(page.getByRole('heading', { name: 'All policies', exact: true })).toBeVisible()
}

export const policyCard = (page: Page, name: string) => page.getByRole('link').filter({ hasText: name })

/** The workspace settings page (sidebar "Settings"), on its "Policy review" section. */
export async function openSettings(page: Page, team: Team) {
  await page.goto(`/${team.workspaceId}/workspace-management?section=policy-review`)
}

export async function openNewPolicy(page: Page, team: Team, name: string) {
  // ?new=1 is what the sidebar's "New policy" button opens, and it works at any width.
  await page.goto(`/${team.workspaceId}/policies?new=1`)
  const dialog = page.getByRole('dialog', { name: 'Create a policy' })
  await dialog.getByLabel('Policy name').fill(name)
  return dialog
}

export async function editSummary(page: Page, summary: string) {
  await page.getByRole('button', { name: 'Edit' }).click()
  const dialog = page.getByRole('dialog', { name: 'Update policy' })
  await dialog.getByLabel(/Summary/).fill(summary)
  return dialog
}

export const horizontalOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

/** A YYYY-MM-DD key for the browser's local calendar day, matching the client. */
export const localDateKey = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const monthIndex = (iso: string) => {
  const [year, month] = iso.slice(0, 7).split('-').map(Number)
  return year * 12 + month - 1
}

const captionMonthIndex = (label: string) => {
  const date = new Date(label)
  return Number.isNaN(date.getTime()) ? -1 : date.getFullYear() * 12 + date.getMonth()
}

/**
 * Pick a day in the open shadcn date-picker calendar. The month is navigated until the
 * target is visible, then the day is chosen by its data-day key, so the test never depends
 * on the user's locale or the current month.
 */
export async function pickCalendarDate(page: Page, iso: string) {
  const calendar = page.locator('.policy-calendar').first()
  await expect(calendar).toBeVisible()
  const target = monthIndex(iso)
  for (let attempt = 0; attempt < 48; attempt++) {
    const captions = (await calendar.locator('.caption_label').allInnerTexts()).map(captionMonthIndex).filter((index) => index >= 0)
    if (!captions.length) continue
    if (captions.includes(target)) break
    if (target < Math.min(...captions)) await calendar.getByRole('button', { name: /previous/i }).first().click()
    else await calendar.getByRole('button', { name: /next/i }).last().click()
  }
  await page.locator(`[data-day="${iso}"] button`).first().click()
}

/** Choose "Between two dates" and a start/end range, opening the picker when needed. */
export async function chooseDateRange(page: Page, dialog: Locator, from: string, until: string) {
  await dialog.getByRole('radio', { name: /Between two dates/ }).check()
  const trigger = dialog.getByRole('button', { name: /Choose start and end dates|choose end date/ })
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
  await pickCalendarDate(page, from)
  await pickCalendarDate(page, until)
}

/**
 * Day numbers in the given month whose range includes `now` (so a published policy is active)
 * and stays inside a single Sunday–Saturday calendar week row (so PolicySchedule renders one bar).
 */
export function currentMonthActiveDays(now = new Date()): readonly [number, number] {
  const today = now.getDate()
  const weekday = now.getDay() // PolicySchedule week rows run Sunday (0) through Saturday (6).
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  const weekStart = Math.max(1, today - weekday)
  const weekEnd = Math.min(lastDay, today + (6 - weekday))
  return [Math.max(weekStart, today - 1), Math.min(weekEnd, today + 1)] as const
}

/**
 * A 3-day range inside a single Sunday–Saturday week row of the given month, so a scheduled
 * policy always renders as one bar in PolicySchedule regardless of which weekday the month starts on.
 */
export function currentMonthSingleWeekDays(now = new Date()): readonly [number, number] {
  const firstWeekday = new Date(now.getFullYear(), now.getMonth(), 1).getDay()
  const secondSunday = (firstWeekday === 0 ? 1 : 8 - firstWeekday) + 7
  return [secondSunday, secondSunday + 2] as const
}

/** Create a policy through the editor with a range inside the current month, so the default calendar month shows it. */
export async function createScheduledPolicy(
  page: Page,
  team: Team,
  name: string,
  fromDay?: number,
  untilDay?: number,
  save: 'publish' | 'draft' = 'publish',
) {
  const now = new Date()
  const [defaultFrom, defaultUntil] = currentMonthSingleWeekDays(now)
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  const from = localDateKey(new Date(now.getFullYear(), now.getMonth(), Math.min(fromDay ?? defaultFrom, lastDay)))
  const until = localDateKey(new Date(now.getFullYear(), now.getMonth(), Math.min(untilDay ?? defaultUntil, lastDay)))
  const dialog = await openNewPolicy(page, team, name)
  await chooseDateRange(page, dialog, from, until)
  // The phone date picker is a bottom sheet that waits for Done; desktop closes after the end date.
  const done = page.getByRole('dialog', { name: 'Choose dates' }).getByRole('button', { name: 'Done' })
  if (await done.count()) await done.click()
  await dialog.getByRole('button', { name: save === 'draft' ? 'Save as draft' : /^(Publish policy|Submit for approval)$/ }).click()
  await expect(dialog).toHaveCount(0)
  return { from, until }
}
