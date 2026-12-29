import type { Page } from '@playwright/test'
import type { Announcement } from '../../../apps/client/src/libs/announcements/types'
import { expect, test } from '../support/fixtures'
import { bell, panel, seedNotifications } from '../support/notifications'
import { sectionLink, settingsPath } from '../workspace-settings/support'

function item(id: string, fields: Partial<Announcement> = {}): Announcement {
  return {
    id, workspaceId: null, scope: 'workspace', level: 'important', state: 'active',
    headline: id, details: 'Please read the update.', linkUrl: null, createdByName: 'Alex Morgan',
    version: 1, needsAcknowledgement: true, endedAt: null,
    startsAt: new Date(Date.now() - 60_000).toISOString(),
    endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...fields,
  }
}

async function enableAnnouncementFeed(page: Page) {
  await page.addInitScript(() => sessionStorage.setItem('e2e-announcement-api', '1'))
}

async function mockAnnouncements(page: Page, items: Announcement[], acknowledge?: () => number) {
  await enableAnnouncementFeed(page)
  await page.route('**/api/v1/me/announcements**', async (route) => {
    const [, id] = new URL(route.request().url()).pathname.split('/announcements')
    const announcement = items.find((entry) => entry.id === decodeURIComponent(id.split('/')[1] ?? ''))
    if (route.request().method() === 'POST' && announcement) {
      expect(route.request().postDataJSON()).toEqual({ version: announcement.version })
      const status = acknowledge?.() ?? 200
      if (status !== 200) {
        await route.fulfill({ status, json: { detail: 'Please try again in a moment.' } })
        return
      }
      announcement.needsAcknowledgement = false
      await route.fulfill({ json: { version: announcement.version } })
    } else if (announcement) {
      await route.fulfill({ json: announcement })
    } else {
      await route.fulfill({ json: { items } })
    }
  })
}

test.beforeEach(({ mode }) => test.skip(mode !== 'mock', 'Mock announcement API'))

test('platform is first, then the next window, with one persistent line and one note @regression', async ({ team }) => {
  const page = await team.as('reviewer')
  await mockAnnouncements(page, [
    item('Workspace important'),
    item('Workspace note', { level: 'normal' }),
    item('Platform important', { scope: 'platform' }),
    item('Platform note', { scope: 'platform', level: 'normal' }),
  ])
  await page.goto(`/${team.workspaceId}`)
  const first = page.getByRole('dialog', { name: 'Platform important' })
  await expect(first).toBeVisible()
  await first.getByRole('button', { name: 'I have read this' }).click()
  const second = page.getByRole('dialog', { name: 'Workspace important' })
  await expect(second).toBeVisible()
  await second.getByRole('button', { name: 'I have read this' }).click()
  const line = page.getByRole('region', { name: 'Important announcement' })
  const note = page.getByRole('region', { name: 'Workspace announcement' })
  await expect(line).toHaveCount(1)
  await expect(line).toContainText('Platform important')
  await expect(line).toContainText('Confirmed')
  await expect(note).toHaveCount(1)
  await expect(note).toContainText('Platform note')
  await note.getByRole('button', { name: 'Got it' }).click()
  await expect(note).toContainText('Workspace note')
  await line.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(first).toBeVisible()
  await expect(first.getByRole('button', { name: 'I have read this' })).toHaveCount(0)
})

test('a failed confirmation keeps its action and focus for a keyboard retry @a11y @regression', async ({ team }) => {
  const page = await team.as('reviewer')
  let attempt = 0
  await mockAnnouncements(page, [item('Read the update', { details: '<em>Plain text</em>' })], () => ++attempt === 1 ? 503 : 200)
  await page.goto(`/${team.workspaceId}`)
  const window = page.getByRole('dialog', { name: 'Read the update' })
  await expect(window.getByText('<em>Plain text</em>', { exact: true })).toBeVisible()
  const confirm = window.getByRole('button', { name: 'I have read this' })
  await expect(window.getByRole('heading', { name: 'Read the update' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(confirm).toBeFocused()
  await confirm.press('Enter')
  await expect(window.getByRole('alert')).toContainText('Please try again in a moment.')
  await expect(confirm).toBeFocused()
  await expect(confirm).toBeEnabled()
  await confirm.press('Enter')
  await expect(window).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Important announcement' })).toContainText('Confirmed')
})

test('an unread important window that ends while open shows it has ended, not a confirmation @regression', async ({ team }) => {
  const page = await team.as('reviewer')
  await page.clock.install()
  const now = Date.now()
  await mockAnnouncements(page, [item('Ending soon', {
    startsAt: new Date(now - 60_000).toISOString(),
    endsAt: new Date(now + 60_000).toISOString(),
  })])
  await page.goto(`/${team.workspaceId}`)
  const window = page.getByRole('dialog', { name: 'Ending soon' })
  await expect(window).toBeVisible()
  await expect(window.getByRole('button', { name: 'I have read this' })).toBeVisible()
  await page.clock.fastForward(61_000)
  await expect(window.getByRole('button', { name: 'I have read this' })).toHaveCount(0)
  await expect(window.getByText('This announcement has ended.')).toBeVisible()
  await expect(window.getByText(/You confirmed/)).toHaveCount(0)
  await window.getByRole('button', { name: 'Close' }).last().click()
  await expect(window).toHaveCount(0)
})

test('a version conflict reloads the latest announcement before confirming again @regression', async ({ team }) => {
  const page = await team.as('reviewer')
  await enableAnnouncementFeed(page)
  const original = item('First version')
  const updated = { ...original, headline: 'Second version', version: 2 }
  let current: Announcement[] = [original]
  let posts = 0
  await page.route('**/api/v1/me/announcements**', async (route) => {
    const request = route.request()
    const [, rest] = new URL(request.url()).pathname.split('/announcements')
    if (request.method() === 'POST') {
      posts += 1
      if (posts === 1) {
        current = [updated]
        await route.fulfill({ status: 409, json: { detail: 'This announcement was updated. Read the latest version and confirm again.' } })
        return
      }
      await route.fulfill({ json: { version: 2, acknowledgedAt: new Date().toISOString() } })
      return
    }
    const requestedId = rest?.split('/')[1]
    await route.fulfill({ json: requestedId ? updated : { items: current } })
  })
  await page.goto(`/${team.workspaceId}`)
  const window = page.getByRole('dialog', { name: 'First version' })
  await expect(window).toBeVisible()
  await window.getByRole('button', { name: 'I have read this' }).click()
  const latest = page.getByRole('dialog', { name: 'Second version' })
  await expect(latest).toBeVisible()
  await latest.getByRole('button', { name: 'I have read this' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Important announcement' })).toContainText('Confirmed')
})

test('the line can arrive while editing and while the discard window is open @regression', async ({ team }) => {
  const page = await team.as('owner')
  await page.clock.install()
  const items: Announcement[] = []
  await mockAnnouncements(page, items)
  await page.goto(settingsPath(team.workspaceId))
  await page.getByLabel('Workspace name').fill('Unsaved edit')
  await sectionLink(page, 'Members').click()
  const discard = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
  await expect(discard).toBeVisible()
  items.push(item('A later important update'))
  await page.clock.fastForward(31_000)
  await expect(discard).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'A later important update' })).toHaveCount(0)
  await discard.getByRole('button', { name: 'Keep editing' }).click()
  await expect(page.getByLabel('Workspace name')).toHaveValue('Unsaved edit')
  const line = page.getByRole('region', { name: 'Important announcement' })
  await expect(line).toContainText('A later important update')
  await expect(page.getByRole('dialog', { name: 'A later important update' })).toHaveCount(0)
  await line.getByRole('button', { name: 'Read', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'A later important update' })).toBeVisible()
})

test('an ended bell entry opens for a member and a scheduled item stays out of the page @regression', async ({ team }) => {
  const page = await team.as('reviewer')
  await mockAnnouncements(page, [
    item('ended-item', { headline: 'Past announcement', state: 'ended' }),
    item('Scheduled announcement', { state: 'scheduled' }),
  ])
  await seedNotifications(page, [{
    title: 'Past announcement', type: 'workspace.announcement',
    data: { announcement_id: 'ended-item' }, workspace: { id: team.workspaceId, name: 'E2E workspace' },
  }])
  await page.goto(`/${team.workspaceId}`)
  await expect(page.getByRole('region', { name: 'Important announcement' })).toHaveCount(0)
  await bell(page).click()
  await panel(page).getByRole('link', { name: /Past announcement/ }).click()
  const opened = page.getByRole('dialog', { name: 'Past announcement' })
  await expect(opened).toBeVisible()
  await expect(opened.getByRole('button', { name: 'I have read this' })).toHaveCount(0)
})

test('closing a note says it can be found again in the bell and offers Show again @regression', async ({ team }) => {
  const page = await team.as('reviewer')
  await mockAnnouncements(page, [item('A normal note', { level: 'normal', details: 'Please read the update.' })])
  await page.goto(`/${team.workspaceId}`)
  const note = page.getByRole('region', { name: 'Workspace announcement' })
  await expect(note).toContainText('A normal note')
  await note.getByRole('button', { name: 'Got it' }).click()
  await expect(note).toHaveCount(0)
  const toast = page.getByRole('status').filter({ hasText: 'Closed' })
  await expect(toast).toBeVisible()
  await expect(toast.getByText('Find it again in the bell.')).toHaveCount(0)
  await page.getByRole('link', { name: 'Policies' }).first().click()
  await expect(page).toHaveURL(/\/policies$/)
  await expect(toast).toBeVisible()
  await toast.getByRole('button', { name: 'Show again' }).click()
  const opened = page.getByRole('dialog', { name: 'A normal note' })
  await expect(opened).toBeVisible()
  await expect(opened).toContainText('Please read the update.')
})

test('an important line names the writer and month-day date, then shows Confirmed and Open @regression', async ({ team }) => {
  const page = await team.as('reviewer')
  await page.setViewportSize({ width: 1440, height: 900 })
  const now = Date.now()
  const ends = new Date(now + 3 * 86_400_000)
  const endsLabel = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(ends)
  await mockAnnouncements(page, [
    item('First important', { createdByName: 'Alex Morgan', startsAt: new Date(now - 60_000).toISOString(), endsAt: ends.toISOString() }),
    item('Second important', { createdByName: 'Maya Chen', startsAt: new Date(now - 120_000).toISOString(), endsAt: ends.toISOString() }),
  ])
  await page.goto(`/${team.workspaceId}`)
  const window = page.getByRole('dialog', { name: 'First important' })
  await expect(window).toBeVisible()
  await expect(window).toHaveAttribute('data-automatic', 'true')
  await expect(window).toContainText('1 of 2.')
  await expect(window).toContainText('Alex Morgan sees who has confirmed.')
  const heading = window.getByRole('heading', { name: 'First important' })
  await expect(heading).toBeFocused()
  expect(await heading.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe('none')

  await window.getByRole('button', { name: 'I have read this' }).click()
  const second = page.getByRole('dialog', { name: 'Second important' })
  await expect(second).toBeVisible()
  await second.getByRole('button', { name: 'I have read this' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const line = page.getByRole('region', { name: 'Important announcement' })
  const levelBox = await line.locator('.announcement-level').boundingBox()
  const headlineBox = await line.locator('.announcement-line-text > strong').boundingBox()
  if (!levelBox || !headlineBox) throw new Error('Line boxes were not measured')
  expect(Math.abs((levelBox.y + levelBox.height / 2) - (headlineBox.y + headlineBox.height / 2))).toBeLessThan(12)
  await expect(line).toContainText(`Alex Morgan, until ${endsLabel}`)
  await expect(line).toContainText('1 of 2')
  await expect(line).toContainText('Confirmed')
  await expect(line.getByRole('button', { name: 'Open', exact: true })).toBeVisible()
  await expect(line.getByRole('button', { name: 'Read', exact: true })).toHaveCount(0)

  await line.getByRole('button', { name: 'Open', exact: true }).click()
  const reopened = page.getByRole('dialog', { name: 'First important' })
  await expect(reopened).toBeVisible()
  await expect(reopened.getByText(/You confirmed on /)).toBeVisible()
  await expect(reopened.getByRole('button', { name: 'Close' }).first()).toBeVisible()
})

test('a note and line fit the page with the sidebar closed at 390 px @mobile', async ({ team }) => {
  const page = await team.as('reviewer')
  await page.setViewportSize({ width: 390, height: 844 })
  await mockAnnouncements(page, [
    item('Long headline '.repeat(6), { needsAcknowledgement: false }),
    item('A note', { level: 'normal', details: 'longword'.repeat(100) }),
  ])
  await page.goto(`/${team.workspaceId}`)
  await expect(page.getByRole('region', { name: 'Important announcement' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Workspace announcement' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main' })).not.toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await expect(page.getByRole('main')).toBeVisible()
})

test('the page starts loading while announcements are still being checked @regression', async ({ team }) => {
  const page = await team.as('owner')
  await enableAnnouncementFeed(page)
  let complete!: () => void
  const responseReady = new Promise<void>((resolve) => { complete = resolve })
  await page.route('**/api/v1/me/announcements?*', async (route) => {
    await responseReady
    await route.fulfill({ json: { items: [] } })
  })
  try {
    await page.goto(settingsPath(team.workspaceId), { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { level: 1, name: 'General', includeHidden: true })).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1, name: 'General' })).toHaveCount(0)
  } finally {
    complete()
  }
  await expect(page.getByRole('heading', { level: 1, name: 'General' })).toBeVisible()
})
