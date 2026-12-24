import { expect, test } from '../support/fixtures'
import { daysFromNow, makeKey, REGULAR_SCOPE, SCANNER_SCOPE, seedApiKeys, storedKeys, storedScopes } from '../support/api-keys'

test.skip(({ mode }) => mode !== 'mock', 'API keys UI flows run against the mock client with seeded state.')

test.describe('Replacing an API key keeps its type', () => {
  for (const { type, scope } of [{ type: 'Scanner', scope: SCANNER_SCOPE }, { type: 'Regular', scope: REGULAR_SCOPE }]) {
    test(`the replacement of a ${type} key is a ${type} key @regression`, async ({ team }) => {
      const page = await team.as('owner')
      await seedApiKeys(page, [makeKey(team.workspaceId, { id: 'rep1', name: 'Nightly job', scopes: [scope], expiresAt: daysFromNow(5) })])
      await page.goto(`/${team.workspaceId}/api-keys`)

      await page.getByRole('button', { name: 'Replace it' }).click()
      const dialog = page.getByRole('dialog', { name: 'Replace ‘Nightly job’' })
      await dialog.getByRole('button', { name: 'Create replacement' }).click()
      await expect(page.getByRole('dialog', { name: 'Copy your new key' })).toBeVisible()

      expect(await storedScopes(page, 'Nightly job')).toEqual([[scope], [scope]])
    })
  }

  test('the type is shown in the replace dialog and cannot be changed @regression', async ({ team }) => {
    const page = await team.as('security_admin')
    await seedApiKeys(page, [makeKey(team.workspaceId, { id: 'rep2', name: 'Nightly job', scopes: [SCANNER_SCOPE] })])
    await page.goto(`/${team.workspaceId}/api-keys`)

    await page.getByRole('button', { name: 'More for Nightly job' }).click()
    await page.getByRole('menuitem', { name: /Replace with a new key/ }).click()

    const types = page.getByRole('dialog', { name: 'Replace ‘Nightly job’' }).getByRole('group', { name: 'Key type' })
    await expect(types.getByRole('radio', { name: 'Scanner' })).toBeChecked()
    await expect(types.getByRole('radio', { name: 'Scanner' })).toBeDisabled()
    await expect(types.getByRole('radio', { name: 'Regular' })).toBeDisabled()
    await expect(types.getByText('A replacement keeps the type of the old key.')).toBeVisible()
  })

  test('a type this app does not know is sent unchanged, never swapped for another @regression', async ({ team }) => {
    const page = await team.as('owner')
    await seedApiKeys(page, [makeKey(team.workspaceId, { id: 'rep3', name: 'Report job', scopes: ['reports:read'], expiresAt: daysFromNow(5) })])
    await page.goto(`/${team.workspaceId}/api-keys`)

    await page.getByRole('button', { name: 'Replace it' }).click()
    const dialog = page.getByRole('dialog', { name: 'Replace ‘Report job’' })
    await expect(dialog.getByRole('radio', { name: 'reports:read' })).toBeChecked()
    await expect(dialog.getByRole('radio')).toHaveCount(1)
    await dialog.getByRole('button', { name: 'Create replacement' }).click()

    // The server decides: it refuses a scope it does not issue, and no key appears.
    await expect(dialog.getByRole('alert')).toContainText('Scopes must be one or more of')
    expect(await storedKeys(page)).toHaveLength(1)
  })
})
