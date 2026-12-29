import { expect, test } from '../support/fixtures'
import { settingsPath } from './support'

test('the owner can preview and publish plain text @smoke', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock announcement API')
  const page = await team.as('owner')
  let published: Record<string, unknown> | undefined
  await page.route('**/api/v1/**/announcements*', async (route) => {
    const request = route.request()
    if (request.method() === 'POST') published = request.postDataJSON()
    await route.fulfill({ json: request.method() === 'POST' ? published : {
      canManage: true,
      items: published ? [{ ...published, id: 'new', state: 'active', createdByName: 'Alex Morgan' }] : [],
    } })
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
  expect(published?.details).toBe('<b>Bring questions</b>')
})

test('the owner can schedule, edit, view confirmations, end and delete @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock announcement API')
  const page = await team.as('owner')
  const future = await page.evaluate(() => {
    const date = new Date(Date.now() + 86_400_000)
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  })
  let item: Record<string, unknown> | undefined

  await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
    const method = route.request().method()
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/confirmations')) {
      await route.fulfill({ json: { confirmedCount: 1, totalMembers: 2, confirmed: [
        { userId: 'reader', displayName: 'Sam Member', acknowledgedAt: '2026-12-27T13:30:00Z' },
      ], unconfirmed: [{ userId: 'waiting', displayName: 'Alex Owner' }] } })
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
  await page.getByLabel('Starts').fill(future)
  await page.getByRole('button', { name: 'Schedule' }).click()
  const scheduled = page.getByRole('region', { name: 'Scheduled' })
  await expect(scheduled.getByRole('heading', { name: 'Access review' })).toBeVisible()
  await scheduled.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Headline').fill('Access review moved')
  await page.getByLabel('Ask everyone to confirm again').check()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(scheduled.getByRole('heading', { name: 'Access review moved' })).toBeVisible()
  await scheduled.getByRole('button', { name: 'Who confirmed' }).click()
  const confirmations = page.getByRole('dialog', { name: 'Who has confirmed' })
  await expect(confirmations.getByText('1 of 2 confirmed')).toBeVisible()
  await expect(confirmations.getByText('Sam Member')).toBeVisible()
  await confirmations.getByRole('button', { name: 'Close' }).click()

  await scheduled.getByRole('button', { name: /More actions/ }).click()
  await page.getByRole('menuitem', { name: 'End now' }).click()
  await page.getByRole('dialog', { name: 'End announcement now?' }).getByRole('button', { name: 'End now' }).click()
  const ended = page.getByRole('region', { name: 'Ended' })
  await expect(ended.getByRole('heading', { name: 'Access review moved' })).toBeVisible()

  await ended.getByRole('button', { name: /More actions/ }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('dialog', { name: 'Delete announcement?' }).getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByRole('heading', { name: 'No announcements yet' })).toBeVisible()
})
