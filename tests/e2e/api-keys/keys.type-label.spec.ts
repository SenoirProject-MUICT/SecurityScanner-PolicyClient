import { expect, test } from '../support/fixtures'
import { daysFromNow, makeKey, SCANNER_SCOPE, seedApiKeys } from '../support/api-keys'

test.skip(({ mode }) => mode !== 'mock', 'API keys UI flows run against the mock client with seeded state.')

test.describe('API key list: each key says its type', () => {
  test('first in the line under the name, in Active, Not used and history @regression', async ({ team }) => {
    const page = await team.as('owner')
    await seedApiKeys(page, [
      makeKey(team.workspaceId, { id: 'lab1', name: 'Nightly job', scopes: [SCANNER_SCOPE] }),
      makeKey(team.workspaceId, { id: 'lab2', name: 'Deploy checks' }),
      makeKey(team.workspaceId, { id: 'lab3', name: 'Future tool', scopes: ['reports:read'], lastUsedAt: daysFromNow(-100), createdAt: daysFromNow(-150) }),
      makeKey(team.workspaceId, { id: 'lab4', name: 'Old job', scopes: [SCANNER_SCOPE], revokedAt: daysFromNow(-2) }),
    ])
    await page.goto(`/${team.workspaceId}/api-keys`)

    const list = page.getByRole('list', { name: 'API keys' })
    const lineUnderName = (name: string) => list.getByRole('listitem').filter({ hasText: name }).getByRole('paragraph').nth(1)
    await expect(lineUnderName('Nightly job')).toHaveText(/^Scanner\s*pdk_live_lab1$/)
    await expect(lineUnderName('Deploy checks')).toHaveText(/^Regular\s*pdk_live_lab2$/)
    await expect(lineUnderName('Future tool')).toHaveText(/^reports:read\s*pdk_live_lab3$/)

    await page.getByRole('tab', { name: /Not used in 90 days/ }).click()
    await expect(lineUnderName('Future tool')).toHaveText(/^reports:read/)

    await page.getByRole('tab', { name: /Revoked and expired/ }).click()
    await expect(lineUnderName('Old job')).toHaveText(/^Scanner/)
  })
})
