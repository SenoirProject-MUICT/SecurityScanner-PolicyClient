import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { settingsPath } from './support'

/** Pick a day some days ahead in our own date picker. */
async function pickDay(page: Page, offsetDays: number) {
  const target = new Date()
  target.setDate(target.getDate() + offsetDays)
  const today = new Date()
  if (target.getMonth() !== today.getMonth() || target.getFullYear() !== today.getFullYear()) {
    await page.getByRole('button', { name: 'Go to the Next Month' }).click()
  }
  const month = target.toLocaleString('en-US', { month: 'long' })
  const day = target.getDate()
  const suffix = day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'
  await page.getByRole('button', { name: new RegExp(`${month} ${day}${suffix}`) }).click()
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
  await page.getByRole('button', { name: /^Starts date/ }).click()
  await pickDay(page, 3)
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

  await page.getByRole('button', { name: /^Starts date/ }).click()
  await pickDay(page, 10)
  await expect(page.getByRole('button', { name: 'Schedule' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0)

  await page.setViewportSize({ width: 900, height: 900 })
  const tablet = await boxes()
  expect(tablet.headlineBox.y).toBeGreaterThanOrEqual(tablet.levelBox.y + tablet.levelBox.height - 1)
  expect(tablet.headlineBox.height).toBeLessThan(30)
  expect(tablet.readBox.y).toBeLessThan(tablet.headlineBox.y)
})
