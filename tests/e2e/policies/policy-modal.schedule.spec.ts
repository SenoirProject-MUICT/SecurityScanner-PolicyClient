import { chooseDateRange, localDateKey, openNewPolicy, pickCalendarDate } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'

type StoredPolicy = { id: string; name: string; effectiveFrom: string | null; effectiveUntil: string | null }

const nextMonthDay = (day: number) => {
  const now = new Date()
  return localDateKey(new Date(now.getFullYear(), now.getMonth() + 1, day))
}

const daysFromToday = (days: number) => {
  const now = new Date()
  return localDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days))
}

const shownDate = (key: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(`${key}T00:00:00`))

test.describe('policy editor when it applies', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('starts permanent, then saves a date range chosen in the date picker @regression', async ({ team }) => {
    await team.as('admin')
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Date ranged policy')

    await expect(dialog.getByRole('radio', { name: /From publishing, no end date/ })).toBeChecked()
    await expect(dialog.getByText('Applies from when you publish it, with no end date.')).toBeVisible()

    await dialog.getByRole('radio', { name: /Between two dates/ }).check()
    const trigger = dialog.getByRole('button', { name: 'Choose start and end dates' })
    await expect(trigger).toBeVisible()
    await trigger.click()

    const from = nextMonthDay(10)
    const until = nextMonthDay(20)
    await pickCalendarDate(page, from)
    await pickCalendarDate(page, until)

    // The trigger now reads as a sentence and the summary says what will happen.
    await expect(dialog.getByRole('button', { name: /choose end date|–/ })).toContainText('–')
    await expect(dialog.getByText(/^Scheduled: applies from/)).toBeVisible()
    await expect(dialog.getByText(/\(11 days\)/)).toBeVisible()

    await dialog.getByRole('button', { name: 'Publish policy' }).click()
    await expect(dialog).toHaveCount(0)

    const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]') as StoredPolicy[], mockKeys.policies)
    const policy = stored.find((item) => item.name === 'Date ranged policy')
    expect(policy?.effectiveFrom).toBe(from)
    expect(policy?.effectiveUntil).toBe(until)
  })

  test('a policy can apply for a single day @regression', async ({ team }) => {
    await team.as('admin')
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'One day policy')

    await dialog.getByRole('radio', { name: /Between two dates/ }).check()
    await dialog.getByRole('button', { name: 'Choose start and end dates' }).click()

    const day = nextMonthDay(15)
    await pickCalendarDate(page, day)
    // Clicking the same day again closes a one-day range rather than clearing it.
    await page.locator(`[data-day="${day}"] button`).first().click()

    await expect(dialog.getByText(/^Scheduled: applies from/)).toBeVisible()
    await expect(dialog.getByText(/\(1 day\)/)).toBeVisible()

    await dialog.getByRole('button', { name: 'Publish policy' }).click()
    await expect(dialog).toHaveCount(0)

    const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]') as StoredPolicy[], mockKeys.policies)
    const policy = stored.find((item) => item.name === 'One day policy')
    expect(policy?.effectiveFrom).toBe(day)
    expect(policy?.effectiveUntil).toBe(day)

    // Reopening the policy keeps the one-day range, not an empty or multi-day one.
    await page.goto(`/${team.workspaceId}/policies/${policy!.id}`)
    await page.getByRole('button', { name: 'Edit' }).click()
    const reopened = page.getByRole('dialog', { name: 'Update policy' })
    await expect(reopened.getByRole('radio', { name: /Between two dates/ })).toBeChecked()
    const formatted = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(`${day}T00:00:00`))
    await expect(reopened.locator('.date-range-trigger')).toContainText(`${formatted} – ${formatted}`)
    await expect(reopened.getByText(/\(1 day\)/)).toBeVisible()
  })

  test('a range that begins today uses the user’s local date, not a scheduled future day @regression', async ({ team }) => {
    await team.as('admin')
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Starts today')

    await dialog.getByRole('radio', { name: /Between two dates/ }).check()
    await dialog.getByRole('button', { name: 'Choose start and end dates' }).click()

    const today = new Date()
    const todayKey = localDateKey(today)
    const tomorrowKey = localDateKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1))
    await pickCalendarDate(page, todayKey)
    await pickCalendarDate(page, tomorrowKey)

    await expect(dialog.getByText(/^Applies until/)).toBeVisible()
    await expect(dialog.getByText(/^Scheduled:/)).toHaveCount(0)
  })

  test('says a range that has ended is over, and still saves it @regression', async ({ team }) => {
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Already over')
    const yesterday = daysFromToday(-1)
    await chooseDateRange(page, dialog, daysFromToday(-10), yesterday)

    const ended = `Ended on ${shownDate(yesterday)}.`
    await expect(dialog.getByText(ended)).toBeVisible()
    await expect(dialog.getByText(/days? left/)).toHaveCount(0)

    await dialog.getByRole('button', { name: 'Publish policy' }).click()
    await expect(dialog).toHaveCount(0)

    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Update policy' }).getByText(ended)).toBeVisible()
  })

  test('a range that ends today still applies @regression', async ({ team }) => {
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Ends today')
    const today = daysFromToday(0)
    await chooseDateRange(page, dialog, daysFromToday(-10), today)

    await expect(dialog.getByText(`Applies until ${shownDate(today)} (1 day left).`)).toBeVisible()
    await expect(dialog.getByText(/^Ended on/)).toHaveCount(0)
  })
})
