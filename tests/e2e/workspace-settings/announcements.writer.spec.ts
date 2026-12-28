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
  await expect(page.getByText('<b>Bring questions</b>', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByRole('heading', { name: 'Office hours' })).toBeVisible()
  expect(published?.details).toBe('<b>Bring questions</b>')
})
