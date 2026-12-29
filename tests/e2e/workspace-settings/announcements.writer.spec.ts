import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { settingsPath } from './support'

/** The shared DateTimePicker popover on desktop, or its bottom sheet on a phone. */
const picker = (page: Page) => page.getByRole('dialog', { name: 'Choose date and time' })

function dayName(month: string, day: number) {
  const suffix = day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'
  return new RegExp(`${month} ${day}${suffix}`)
}

/** Pick a day some days ahead in the open shared DateTimePicker calendar. */
async function pickDay(panel: Locator, offsetDays: number) {
  const today = new Date()
  const target = new Date(today)
  target.setDate(target.getDate() + offsetDays)
  if (target.getMonth() !== today.getMonth() || target.getFullYear() !== today.getFullYear()) {
    await panel.getByRole('button', { name: 'Go to the Next Month' }).click()
  }
  await panel.getByRole('button', { name: dayName(target.toLocaleString('en-US', { month: 'long' }), target.getDate()) }).click()
}

/** Open a Starts/Ends picker, run `inside`, then confirm with Done. */
async function withPicker(page: Page, trigger: Locator, inside: (panel: Locator) => Promise<void>) {
  await trigger.click()
  const panel = picker(page)
  await expect(panel).toBeVisible()
  await inside(panel)
  await panel.getByRole('button', { name: 'Done' }).click()
  await expect(panel).toBeHidden()
}

test('the owner can preview and publish plain text @smoke', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock announcement API')
  const page = await team.as('owner')
  let published: Record<string, unknown> | undefined
  let items: Record<string, unknown>[] = []
  await page.route('**/api/v1/**/announcements**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() === 'GET' && path.endsWith('/confirmations')) {
      await route.fulfill({ json: { confirmedCount: 0, totalMembers: 3, confirmed: [], unconfirmed: [] } })
      return
    }
    if (request.method() === 'POST') {
      published = request.postDataJSON()
      const created = { ...published, id: 'new', state: 'active', scope: 'workspace', createdByName: 'Alex Morgan' }
      items = [created]
      await route.fulfill({ json: created })
      return
    }
    await route.fulfill({ json: { canManage: true, items } })
  })
  await page.goto(settingsPath(team.workspaceId, 'announcements'))
  await page.getByRole('button', { name: 'Write announcement' }).click()
  await page.getByLabel('Headline').fill('Office hours')
  await page.getByLabel('Details').fill('<b>Bring questions</b>')
  await expect(page.getByRole('region', { name: 'Preview' }).getByText('<b>Bring questions</b>', { exact: true })).toBeVisible()
  await page.getByLabel('Link (optional)').fill('https://EXAMPLE.test/path')
  const previewLink = page.getByRole('region', { name: 'Preview' }).getByRole('link', { name: /example.test/i })
  await expect(previewLink).toHaveAttribute('href', 'https://example.test/path')
  await expect(previewLink).toHaveAttribute('rel', 'noopener noreferrer')
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByRole('heading', { name: 'Office hours' })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: 'Your announcement is showing' })).toBeVisible()
  expect(published?.details).toBe('<b>Bring questions</b>')
})

test('the owner can schedule, edit, view confirmations, end and delete @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock announcement API')
  const page = await team.as('owner')
  let item: Record<string, unknown> | undefined

  await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
    const method = route.request().method()
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/confirmations')) {
      await route.fulfill({ json: { confirmedCount: 1, totalMembers: 2, confirmed: [
        { userId: 'reader', displayName: 'Sam Member', acknowledgedAt: '2026-12-27T13:30:00Z' },
      ], unconfirmed: [{ userId: 'waiting', displayName: 'Alex Morgan' }] } })
      return
    }
    if (method === 'PATCH') {
      expect(route.request().postDataJSON()).toMatchObject({ requireReconfirm: true })
      item = { ...item, ...route.request().postDataJSON() }
    } else if (method === 'POST') {
      item = path.endsWith('/end') ? { ...item, state: 'ended' } : {
        ...route.request().postDataJSON(), id: 'scheduled-item', state: 'scheduled',
        scope: 'workspace', createdByName: 'Alex Morgan',
      }
    } else if (method === 'DELETE') {
      item = undefined
      await route.fulfill({ status: 204 })
      return
    }

    await route.fulfill({ json: method === 'GET' ? { canManage: true, items: item ? [item] : [] } : item })
  })

  await page.goto(settingsPath(team.workspaceId, 'announcements'))
  await page.getByRole('button', { name: 'Write announcement' }).click()
  await page.getByRole('radio', { name: /^Important/ }).check()
  await page.getByLabel('Headline').fill('Access review')
  await withPicker(page, page.getByRole('button', { name: /^Starts: / }), async (panel) => {
    await pickDay(panel, 3)
  })
  await page.getByRole('button', { name: 'Schedule' }).click()
  const scheduled = page.getByRole('region', { name: 'Scheduled' })
  await expect(scheduled.getByRole('heading', { name: 'Access review' })).toBeVisible()
  await scheduled.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Headline').fill('Access review moved')
  await page.getByLabel('Ask everyone to confirm again').check()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(scheduled.getByRole('heading', { name: 'Access review moved' })).toBeVisible()
  await scheduled.getByRole('button', { name: /More actions/ }).click()
  await page.getByRole('menuitem', { name: 'Who has confirmed' }).click()
  const confirmations = page.getByRole('dialog', { name: '1 of 2 confirmed' })
  await expect(confirmations.getByText('Sam Member')).toBeVisible()
  await expect(confirmations.getByText('Not yet')).toBeVisible()
  await expect(confirmations.getByRole('listitem')).toHaveCount(2)
  await expect(confirmations.getByText('Alex Morgan', { exact: true })).toHaveCount(1)
  await confirmations.getByRole('button', { name: 'Close' }).last().click()

  await scheduled.getByRole('button', { name: /More actions/ }).click()
  await page.getByRole('menuitem', { name: 'End now' }).click()
  await page.getByRole('dialog', { name: 'End announcement now?' }).getByRole('button', { name: 'End now' }).click()
  const ended = page.getByRole('region', { name: 'Ended' })
  await expect(ended.getByRole('heading', { name: 'Access review moved' })).toBeVisible()

  await ended.getByRole('button', { name: /More actions/ }).click()
  await page.getByRole('menuitem', { name: 'Delete…' }).click()
  await page.getByRole('dialog', { name: 'Delete this announcement?' }).getByRole('button', { name: 'Delete announcement' }).click()
  await expect(page.getByRole('heading', { name: 'No announcements yet' })).toBeVisible()
})

test('the writer shows each problem under its field and focuses the first one @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock announcement API')
  const page = await team.as('owner')
  await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
    await route.fulfill({ json: { canManage: true, items: [] } })
  })
  await page.goto(settingsPath(team.workspaceId, 'announcements'))
  await page.getByRole('button', { name: 'Write announcement' }).click()
  const headline = page.getByLabel('Headline')
  await expect(headline).toHaveAttribute('placeholder', 'What should everyone know?')

  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByText('Write a headline.')).toBeVisible()
  await expect(headline).toHaveAttribute('aria-invalid', 'true')
  await expect(headline).toBeFocused()

  await headline.fill('A headline')
  await page.getByLabel('Link (optional)').fill('http://intranet')
  await page.getByRole('button', { name: 'Publish' }).click()
  const link = page.getByLabel('Link (optional)')
  await expect(page.getByText('Use a full address that starts with https://')).toBeVisible()
  await expect(link).toHaveAttribute('aria-invalid', 'true')
  await expect(link).toBeFocused()
  await expect(headline).not.toHaveAttribute('aria-invalid', 'true')
})

test('the writer previews the line and window with counters and time in the footer @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock announcement API')
  const page = await team.as('owner')
  await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
    await route.fulfill({ json: { canManage: true, items: [] } })
  })
  await page.goto(settingsPath(team.workspaceId, 'announcements'))
  await page.getByRole('button', { name: 'Write announcement' }).click()
  const preview = page.getByRole('region', { name: 'Preview' })

  await expect(page.getByText(/3 people see it from .+, .+\./)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Publish' })).toBeVisible()
  await page.getByLabel('Headline').fill('The access review starts on Monday')
  await page.getByLabel('Details').fill('Hello')
  await expect(page.getByText('34 / 90')).toBeVisible()
  await expect(page.getByText('5 / 1,000')).toBeVisible()
  await expect(page.getByText('Plain text')).toBeVisible()

  await page.getByRole('radio', { name: /^Important/ }).check()
  await expect(page.getByText(/3 people confirm it from .+, .+\./)).toBeVisible()
  await expect(preview.getByText('Important')).toBeVisible()
  await expect(preview.getByText('Read', { exact: true })).toBeVisible()
  await expect(preview.getByText('I have read this')).toBeVisible()
  await expect(preview.getByText(/Alex Admin, until/)).toBeVisible()
  await expect(preview.locator('svg.illo')).toHaveCount(1)

  const strip = preview.locator('.announcement-preview-strip')
  const level = strip.locator('.announcement-level')
  const headline = strip.locator('strong')
  const read = strip.locator('.announcement-preview-read')
  const boxes = async () => {
    const [levelBox, headlineBox, readBox] = await Promise.all([level.boundingBox(), headline.boundingBox(), read.boundingBox()])
    if (!levelBox || !headlineBox || !readBox) throw new Error('Preview line boxes were not measured')
    return { levelBox, headlineBox, readBox }
  }
  const desktop = await boxes()
  expect(desktop.headlineBox.y).toBeGreaterThanOrEqual(desktop.levelBox.y + desktop.levelBox.height - 1)
  expect(desktop.headlineBox.height).toBeLessThan(30)
  expect(desktop.readBox.y).toBeLessThan(desktop.headlineBox.y)
  expect(desktop.readBox.x).toBeGreaterThan(desktop.levelBox.x + desktop.levelBox.width)

  await withPicker(page, page.getByRole('button', { name: /^Starts: / }), async (panel) => {
    await pickDay(panel, 10)
  })
  await expect(page.getByRole('button', { name: 'Schedule' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0)

  await page.setViewportSize({ width: 900, height: 900 })
  const tablet = await boxes()
  expect(tablet.headlineBox.y).toBeGreaterThanOrEqual(tablet.levelBox.y + tablet.levelBox.height - 1)
  expect(tablet.headlineBox.height).toBeLessThan(30)
  expect(tablet.readBox.y).toBeLessThan(tablet.headlineBox.y)
})

test.describe('shared DateTimePicker in the announcement writer', () => {
  // Fixed clock (2027-01-18T03:00Z): Bangkok keeps the same calendar day and makes the saved instants deterministic.
  test.use({ locale: 'en-US', timezoneId: 'Asia/Bangkok' })

  test('the writer picks Starts and Ends with the shared picker date, columns and typed time @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'Mock announcement API')
    const page = await team.as('owner')
    await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
    let item: Record<string, unknown> | undefined
    await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path.endsWith('/confirmations')) {
        await route.fulfill({ json: { confirmedCount: 0, totalMembers: 3, confirmed: [], unconfirmed: [] } })
        return
      }
      if (request.method() === 'POST') {
        const body = request.postDataJSON()
        item = { ...body, id: 'new', state: 'scheduled', scope: 'workspace', createdByName: 'Alex Morgan' }
        await route.fulfill({ json: item })
        return
      }
      await route.fulfill({ json: { canManage: true, items: item ? [item] : [] } })
    })
    await page.goto(settingsPath(team.workspaceId, 'announcements'))
    await page.getByRole('button', { name: 'Write announcement' }).click()
    await page.getByLabel('Headline').fill('Access review')

    const starts = page.getByRole('button', { name: /^Starts: / })
    const ends = page.getByRole('button', { name: /^Ends: / })
    await expect(starts).toHaveAccessibleName('Starts: Jan 18, 2027 · 10:00')
    await expect(ends).toHaveAccessibleName('Ends: Jan 25, 2027 · 10:00')

    // Pick a day in the calendar and click the Hour and Minute columns; the picker stays open until Done.
    await starts.click()
    const startPicker = picker(page)
    await expect(startPicker).toBeVisible()
    await startPicker.getByRole('grid', { name: 'January 2027' }).getByRole('button', { name: dayName('January', 20) }).click()
    const hours = startPicker.getByRole('group', { name: 'Hour' })
    const minutes = startPicker.getByRole('group', { name: 'Minute' })
    await hours.getByRole('button', { name: '14', exact: true }).click()
    await minutes.getByRole('button', { name: '30', exact: true }).click()
    await expect(startPicker).toBeVisible()
    await expect(hours.getByRole('button', { name: '14', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(minutes.getByRole('button', { name: '30', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(startPicker.getByRole('textbox', { name: /Time/ })).toHaveValue('14:30')
    await expect(startPicker.getByText('Jan 20, 2027 · 14:30')).toBeVisible()
    await startPicker.getByRole('button', { name: 'Done' }).click()
    await expect(startPicker).toBeHidden()
    await expect(starts).toBeFocused()
    await expect(starts).toHaveAccessibleName('Starts: Jan 20, 2027 · 14:30')

    // Pick the Ends day and type an exact time.
    await ends.click()
    const endPicker = picker(page)
    await expect(endPicker).toBeVisible()
    await endPicker.getByRole('grid', { name: 'January 2027' }).getByRole('button', { name: dayName('January', 22) }).click()
    const timeInput = endPicker.getByRole('textbox', { name: /Time/ })
    await timeInput.fill('18:45')
    await expect(timeInput).toHaveValue('18:45')
    await endPicker.getByRole('button', { name: 'Done' }).click()
    await expect(endPicker).toBeHidden()
    await expect(ends).toHaveAccessibleName('Ends: Jan 22, 2027 · 18:45')

    await page.getByRole('button', { name: 'Schedule' }).click()
    await expect(page.getByRole('dialog', { name: 'Write an announcement' })).toBeHidden()
    await expect(page.getByRole('region', { name: 'Scheduled' }).getByRole('heading', { name: 'Access review' })).toBeVisible()
    expect(item?.startsAt).toBe('2027-01-20T07:30:00.000Z')
    expect(item?.endsAt).toBe('2027-01-22T11:45:00.000Z')
  })

  test('the writer keeps start and end validation on the shared picker and focuses its trigger @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'Mock announcement API')
    const page = await team.as('owner')
    await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
    await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
      await route.fulfill({ json: { canManage: true, items: [] } })
    })
    await page.goto(settingsPath(team.workspaceId, 'announcements'))
    await page.getByRole('button', { name: 'Write announcement' }).click()
    await page.getByLabel('Headline').fill('Access review')

    const starts = page.getByRole('button', { name: /^Starts: / })
    const ends = page.getByRole('button', { name: /^Ends: / })

    // Clearing the time keeps the picked day and the required day, but saving reports the missing time on Starts.
    await starts.click()
    await picker(page).getByRole('textbox', { name: /Time/ }).fill('')
    await picker(page).getByRole('button', { name: 'Done' }).click()
    await expect(picker(page)).toBeHidden()
    await expect(starts).toHaveAccessibleName('Starts: Jan 18, 2027 · --:--')
    await page.getByRole('button', { name: 'Publish' }).click()
    await expect(page.getByText('Enter a start date and time.')).toBeVisible()
    await expect(starts).toHaveAttribute('aria-invalid', 'true')
    await expect(starts).toHaveAttribute('aria-describedby', /-start-error$/)
    await expect(starts).toBeFocused()

    // Typing a valid time restores it and clears the error; a start in the future switches Publish to Schedule.
    await starts.click()
    await picker(page).getByRole('textbox', { name: /Time/ }).fill('14:30')
    await picker(page).getByRole('button', { name: 'Done' }).click()
    await expect(starts).toHaveAccessibleName('Starts: Jan 18, 2027 · 14:30')
    await expect(starts).not.toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByText('Enter a start date and time.')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Schedule' })).toBeVisible()

    // An end before the start is rejected under Ends and focuses the Ends trigger.
    await ends.click()
    const endPicker = picker(page)
    await endPicker.getByRole('grid', { name: 'January 2027' }).getByRole('button', { name: dayName('January', 17) }).click()
    await endPicker.getByRole('button', { name: 'Done' }).click()
    await expect(ends).toHaveAccessibleName('Ends: Jan 17, 2027 · 10:00')
    await page.getByRole('button', { name: 'Schedule' }).click()
    await expect(page.getByText('The end must be after the start.')).toBeVisible()
    await expect(ends).toHaveAttribute('aria-invalid', 'true')
    await expect(ends).toHaveAttribute('aria-describedby', /-end-error$/)
    await expect(ends).toBeFocused()
    await expect(starts).not.toHaveAttribute('aria-invalid', 'true')
  })

  test('the writer opens Starts and Ends as tap-sized bottom sheets on a 390 px phone @mobile @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'Mock announcement API')
    const page = await team.as('owner')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
    await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
      await route.fulfill({ json: { canManage: true, items: [] } })
    })
    await page.goto(settingsPath(team.workspaceId, 'announcements'))
    await page.getByRole('button', { name: 'Write announcement' }).click()

    const starts = page.getByRole('button', { name: /^Starts: / })
    await starts.click()
    const sheet = picker(page)
    await expect(sheet).toBeVisible()
    const sheetBox = await sheet.boundingBox()
    expect(sheetBox).not.toBeNull()
    expect(sheetBox!.width).toBeLessThanOrEqual(390)

    const hour18 = sheet.getByRole('group', { name: 'Hour' }).getByRole('button', { name: '18', exact: true })
    await hour18.click()
    expect((await hour18.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    const minute15 = sheet.getByRole('group', { name: 'Minute' }).getByRole('button', { name: '15', exact: true })
    await minute15.click()
    expect((await minute15.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await sheet.getByRole('grid', { name: 'January 2027' }).getByRole('button', { name: dayName('January', 20) }).click()

    // Done must stay on top of the announcement sheet, not hidden behind it.
    const done = sheet.getByRole('button', { name: 'Done' })
    await expect.poll(() => done.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return Boolean(hit && element.contains(hit))
    })).toBe(true)
    await done.click()
    await expect(sheet).toBeHidden()
    await expect(starts).toHaveAccessibleName('Starts: Jan 20, 2027 · 18:15')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

    const ends = page.getByRole('button', { name: /^Ends: / })
    await ends.click()
    const endSheet = picker(page)
    await expect(endSheet).toBeVisible()
    await expect(endSheet.getByRole('textbox', { name: /Time/ })).toHaveValue('10:00')
    await endSheet.getByRole('button', { name: 'Done' }).click()
    await expect(endSheet).toBeHidden()
    await expect(ends).toHaveAccessibleName('Ends: Jan 25, 2027 · 10:00')
  })
})

test('the owner list keeps live and scheduled items while merging ended history once @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock announcement API')
  const page = await team.as('owner')
  const now = Date.now()
  const base = {
    scope: 'workspace', workspaceId: team.workspaceId, level: 'important', details: 'Read this.',
    linkUrl: null, startsAt: new Date(now - 3_600_000).toISOString(), endsAt: new Date(now + 86_400_000).toISOString(),
    endedAt: null, version: 1, createdByName: 'Alex Morgan', needsAcknowledgement: true, acknowledgedAt: null,
  }
  const active = { ...base, id: 'live', headline: 'Live announcement', state: 'active' }
  const scheduled = { ...base, id: 'scheduled', headline: 'Scheduled announcement', state: 'scheduled', needsAcknowledgement: false, startsAt: new Date(now + 86_400_000).toISOString(), endsAt: new Date(now + 2 * 86_400_000).toISOString() }
  const ended = { ...base, id: 'ended', headline: 'Older ended', state: 'ended', needsAcknowledgement: false }
  const includeEndedRequests: Array<string | null> = []

  await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith('/confirmations')) {
      await route.fulfill({ json: { confirmedCount: 5, totalMembers: 7, confirmed: [], unconfirmed: [] } })
      return
    }
    const includeEnded = url.searchParams.get('includeEnded')
    includeEndedRequests.push(includeEnded)
    await route.fulfill({ json: { canManage: true, items: includeEnded === 'false' ? [active, scheduled] : [active, scheduled, ended] } })
  })

  await page.goto(settingsPath(team.workspaceId, 'announcements'))
  const showing = page.getByRole('region', { name: 'Showing' })
  await expect(showing.getByRole('heading', { name: 'Live announcement' })).toBeVisible()
  await expect(showing.getByRole('button', { name: 'Edit' })).toBeVisible()
  await expect(showing.getByRole('button', { name: 'End now' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Scheduled' }).getByRole('heading', { name: 'Scheduled announcement' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Ended' }).getByRole('heading', { name: 'Older ended' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Live announcement' })).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'Scheduled announcement' })).toHaveCount(1)
  expect(includeEndedRequests).toContain('false')
  expect(includeEndedRequests).toContain(null)
})

test('confirmation counts reload when an announcement gets a new version @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock announcement API')
  const page = await team.as('owner')
  await page.clock.install()
  const now = Date.now()
  let version = 1
  let confirmedCount = 5
  const base = {
    id: 'access', scope: 'workspace', workspaceId: team.workspaceId, level: 'important', headline: 'Access review',
    details: 'Read this.', linkUrl: null, startsAt: new Date(now - 3_600_000).toISOString(),
    endsAt: new Date(now + 86_400_000).toISOString(), endedAt: null, state: 'active',
    createdByName: 'Alex Morgan', needsAcknowledgement: true, acknowledgedAt: null,
  }
  await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/confirmations')) {
      await route.fulfill({ json: { confirmedCount, totalMembers: 7, confirmed: [], unconfirmed: [] } })
      return
    }
    await route.fulfill({ json: { canManage: true, items: [{ ...base, version }] } })
  })
  await page.goto(settingsPath(team.workspaceId, 'announcements'))
  await expect(page.getByText('5 of 7 confirmed')).toBeVisible()
  version = 2
  confirmedCount = 0
  await page.clock.fastForward(31_000)
  await expect(page.getByText('0 of 7 confirmed')).toBeVisible()
  await page.getByRole('button', { name: /More actions for Access review/ }).click()
  await page.getByRole('menuitem', { name: 'Who has confirmed' }).click()
  await expect(page.getByRole('dialog', { name: '0 of 7 confirmed' })).toBeVisible()
})
