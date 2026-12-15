import { expect, test } from '../support/fixtures'
import { seedMockWorkspaces, workspaceRow } from '../support/mock-workspaces'

test.describe('Leaving a workspace', () => {
  test('a reviewer confirms, the row goes and a toast says so @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'Leaving one of several workspaces is seeded through the mock client.')
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedMockWorkspaces(page, [
      { name: 'Home base', role: 'owner', isDefault: true },
      { name: 'Design Guild', role: 'reviewer', members: 3, activityDaysAgo: 2 },
    ])
    await page.goto('/')
    await page.getByRole('button', { name: 'More actions for Design Guild' }).click()
    await page.getByRole('menuitem', { name: 'Leave workspace' }).click()

    const dialog = page.getByRole('alertdialog')
    await expect(dialog.getByRole('heading', { name: 'Leave Design Guild?' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(workspaceRow(page, 'Design Guild')).toBeVisible()

    await page.getByRole('button', { name: 'More actions for Design Guild' }).click()
    await page.getByRole('menuitem', { name: 'Leave workspace' }).click()
    await dialog.getByRole('button', { name: 'Leave workspace' }).click()
    await expect(page.getByText('You left Design Guild')).toBeVisible()
    await expect(workspaceRow(page, 'Design Guild')).toHaveCount(0)
    await expect(workspaceRow(page, 'Home base')).toBeVisible()
  })

  test('the owner cannot leave: the reason is shown and leads to Workspace settings @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'The owner menu is seeded through the mock client; the server refusal has its own tests.')
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedMockWorkspaces(page, [{ name: 'Home base', role: 'owner' }])
    await page.goto('/')
    await page.getByRole('button', { name: 'More actions for Home base' }).click()
    await expect(page.getByRole('menuitem', { name: 'Leave workspace' })).toHaveAttribute('aria-disabled', 'true')
    await expect(page.getByText('You own this workspace, so you can’t leave it.')).toBeVisible()
    await page.getByRole('button', { name: 'Transfer ownership' }).click()
    await expect(page).toHaveURL(/\/workspace-management\?section=danger$/)
    await expect(page.getByText('Danger zone').first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Delete workspace' })).toBeVisible()
  })

  test('a security admin can leave, a reviewer can leave, the owner cannot, with the real server @regression', async ({ team, mode }) => {
    test.skip(mode !== 'stack', 'Needs the real API.')
    for (const persona of ['security_admin', 'reviewer'] as const) {
      const page = await team.as(persona)
      await page.goto('/')
      await page.getByRole('button', { name: 'More actions for E2E workspace' }).click()
      await page.getByRole('menuitem', { name: 'Leave workspace' }).click()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Leave workspace' }).click()
      await expect(page.getByRole('heading', { name: 'Set up your workspace' })).toBeVisible()
    }
    const owner = await team.as('owner')
    await owner.goto('/')
    await owner.getByRole('button', { name: 'More actions for E2E workspace' }).click()
    await expect(owner.getByRole('menuitem', { name: 'Leave workspace' })).toHaveAttribute('aria-disabled', 'true')
  })
})
