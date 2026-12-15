import { expect, test } from '../support/fixtures'

for (const persona of ['security_admin', 'reviewer'] as const) {
  test(`${persona} sees no settings action @regression`, async ({ team }) => {
    const page = await team.as(persona)
    await page.goto('/')
    await page.getByRole('button', { name: 'More actions for E2E workspace' }).click()
    await expect(page.getByRole('menuitem', { name: 'Open workspace' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Open settings' })).toHaveCount(0)
  })
}

test('the owner opens Workspace settings on its General section @regression', async ({ team }) => {
  const page = await team.as('owner')
  await page.goto('/')
  await page.getByRole('button', { name: 'More actions for E2E workspace' }).click()
  await page.getByRole('menuitem', { name: 'Open settings' }).click()
  await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/workspace-management\\?section=general$`))
  await expect(page.getByRole('button', { name: 'Danger zone' })).toBeVisible()
})
