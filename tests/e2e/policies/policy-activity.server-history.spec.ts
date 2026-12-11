import { devices, type BrowserContext, type Page } from '@playwright/test'
import { heading, openNewPolicy } from '../support/app'
import { expect, test, type Mode, type StackTeam, type Team } from '../support/fixtures'
import { createMockTeam } from '../support/mock-team'
import { api } from '../support/stack'
import { createStackTeam } from '../support/stack-team'

/** The mock client keeps activity in this localStorage key; the stack keeps it in the database. */
const mockActivityKey = 'policy-desk.activity.v1'

/** A zone whose calendar date differs from UTC right now, reproducing the 00:00–07:00
 * Asia/Bangkok mismatch at any hour: from 10:00 UTC a UTC+14 zone is already on tomorrow,
 * and before that a UTC-10 zone is still on yesterday. */
function zoneOffsetFromUtc() {
  const utcToday = new Date().toISOString().slice(0, 10)
  const ahead = new Date().getUTCHours() >= 10
  const offsetHours = ahead ? 14 : -10
  const localToday = new Date(Date.now() + offsetHours * 3_600_000).toISOString().slice(0, 10)
  if (localToday === utcToday) throw new Error('Could not force a local/UTC date difference.')
  return { timezoneId: ahead ? 'Pacific/Kiritimati' : 'Pacific/Honolulu', localToday, utcToday }
}

const dayAfter = (day: string) =>
  new Date(new Date(`${day}T00:00:00Z`).setUTCDate(new Date(`${day}T00:00:00Z`).getUTCDate() + 1))
    .toISOString()
    .slice(0, 10)

/** A signed-in admin team whose browser runs in the offset zone, in either data mode. */
async function teamInZone(mode: Mode, browser: import('@playwright/test').Browser, baseURL: string, timezoneId: string) {
  const contexts: BrowserContext[] = []
  const context = await browser.newContext({ ...devices['Desktop Chrome'], baseURL, timezoneId })
  contexts.push(context)
  const page = await context.newPage()
  const team: Team =
    mode === 'mock'
      ? await createMockTeam(page)
      : await createStackTeam(page, async () => {
          const memberContext = await browser.newContext({ ...devices['Desktop Chrome'], baseURL, timezoneId })
          contexts.push(memberContext)
          return memberContext.newPage()
        })
  const signedIn = await team.as('admin')
  return { team, page: signedIn, close: async () => Promise.all(contexts.map((item) => item.close())) }
}

async function publishWithDateRange(page: Page, team: Team, name: string, from: string, until: string) {
  const dialog = await openNewPolicy(page, team, name)
  await dialog.getByRole('button', { name: 'Date range' }).click()
  await dialog.getByLabel('Starts on').fill(from)
  await dialog.getByLabel('Ends on').fill(until)
  await dialog.getByRole('button', { name: 'Publish policy' }).click()
  await expect(heading(page, name)).toBeVisible()
  return page.locator('.policy-status-strip .policy-status')
}

async function recordedActivity(mode: Mode, team: Team, page: Page, policyName: string): Promise<string[]> {
  if (mode === 'mock') {
    const rows = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? '[]') as { policyName: string; type: string }[],
      mockActivityKey,
    )
    return rows.filter((row) => row.policyName === policyName).map((row) => row.type)
  }
  const response = await api(
    'GET',
    `/policies/activity?workspace_id=${team.workspaceId}`,
    (team as StackTeam).people.admin.token,
  )
  expect(response.status).toBe(200)
  const rows = response.body as { policyName: string; type: string }[]
  return rows.filter((row) => row.policyName === policyName).map((row) => row.type)
}

test.describe('policy history follows the user who acted, not the server clock', () => {
  test('a policy starting on local today is added, not scheduled @regression', async ({ mode, browser, baseURL }) => {
    const { timezoneId, localToday, utcToday } = zoneOffsetFromUtc()
    const { team, page, close } = await teamInZone(mode, browser, baseURL!, timezoneId)
    try {
      expect(localToday).not.toBe(utcToday)

      const badge = await publishWithDateRange(page, team, 'Starts local today', localToday, dayAfter(localToday))

      await expect(badge).toHaveText('Active')
      expect(await recordedActivity(mode, team, page, 'Starts local today')).toEqual(['added'])
    } finally {
      await close()
    }
  })

  test('a policy starting on local tomorrow is scheduled, and the history says so @regression', async ({ mode, browser, baseURL }) => {
    const { timezoneId, localToday } = zoneOffsetFromUtc()
    const { team, page, close } = await teamInZone(mode, browser, baseURL!, timezoneId)
    try {
      const starts = dayAfter(localToday)
      const badge = await publishWithDateRange(page, team, 'Starts local tomorrow', starts, dayAfter(starts))

      await expect(badge).toHaveText('Scheduled')
      expect((await recordedActivity(mode, team, page, 'Starts local tomorrow')).sort()).toEqual(['added', 'scheduled'])
    } finally {
      await close()
    }
  })
})
