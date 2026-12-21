import { expect, test, type Mode, type StackTeam, type Team } from '../support/fixtures'
import { apiWorkspaceAction } from '../support/stack-team'
import { mockKeys } from '../support/mock-team'

async function openDangerZone(page: import('@playwright/test').Page, team: Team) {
  await page.goto(`/${team.workspaceId}/workspace-management?section=danger`)
}

/** The seeded Security admin stops being one, so there is nobody left to receive the workspace. */
async function demoteSecurityAdmin(team: Team, mode: Mode, page: import('@playwright/test').Page) {
  if (mode === 'mock') {
    await page.evaluate(({ key }) => {
      const data = JSON.parse(window.localStorage.getItem(key) ?? '{}')
      const row = (data.members ?? []).find((member: { role: string }) => member.role === 'security_admin')
      if (row) row.role = 'reviewer'
      window.localStorage.setItem(key, JSON.stringify(data))
    }, { key: mockKeys.workspaces })
    return
  }
  const { people, workspaceId } = team as StackTeam
  const { members } = await apiWorkspaceAction(people.admin.token, { action: 'list-members', workspaceId })
  const row = members.find((member: { user_id: string }) => member.user_id === people.security_admin.id)
  await apiWorkspaceAction(people.admin.token, { action: 'set-role', workspaceId, memberId: row.id, role: 'reviewer' })
}

const blockedReason = 'No active Security admin can receive ownership. Promote someone in Members first.'

test.describe('Transfer ownership', () => {
  test('without an active Security admin the disabled button explains itself and offers Members @regression @a11y', async ({ team, mode, page }) => {
    await team.as('owner')
    await demoteSecurityAdmin(team, mode, page)

    await openDangerZone(page, team)
    const transfer = page.getByRole('button', { name: 'Transfer ownership' })
    await expect(transfer).toBeDisabled()
    await expect(transfer).toHaveAccessibleDescription(blockedReason)
    await expect(page.getByText(blockedReason)).toBeVisible()
    await page.getByRole('heading', { name: 'Danger zone' }).focus()
    await page.keyboard.press('Tab')
    await expect(transfer).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Transfer ownership' })).toHaveCount(0)

    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Go to Members' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/workspace-management\\?section=members$`))
    await expect(page.getByRole('heading', { name: 'Members' })).toBeFocused()
  })

  test.describe('Phone recovery action', () => {
    test.use({ hasTouch: true })

    test('the reason is visible and Go to Members works by touch @mobile @a11y', async ({ team, mode, page }) => {
      await team.as('owner')
      await demoteSecurityAdmin(team, mode, page)
      await openDangerZone(page, team)

      const transfer = page.getByRole('button', { name: 'Transfer ownership' })
      await expect(transfer).toBeDisabled()
      await expect(transfer).toHaveAccessibleDescription(blockedReason)
      await expect(page.getByText(blockedReason)).toBeVisible()
      const goToMembers = page.getByRole('link', { name: 'Go to Members' })
      await expect.poll(async () => (await goToMembers.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
      await goToMembers.tap()
      await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/workspace-management\\?section=members$`))
      await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible()
    })
  })

  test('the owner hands the workspace to an active Security admin and lands back as one of them @smoke', async ({ team }) => {
    const page = await team.as('owner')
    await openDangerZone(page, team)

    await page.getByRole('button', { name: 'Transfer ownership' }).click()
    const dialog = page.getByRole('dialog', { name: 'Transfer ownership' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('They become the Owner; you become a Security admin. Only they can hand it back.')).toBeVisible()

    const confirm = dialog.getByRole('button', { name: 'Transfer ownership' })
    await expect(confirm).toBeDisabled()

    await dialog.getByRole('combobox', { name: 'New owner' }).click()
    await page.getByRole('option', { name: /Secadmin|security_admin/i }).click()
    await expect(dialog.getByText(/becomes the Owner of/)).toBeVisible()

    const nameField = dialog.getByLabel('Type the workspace name to confirm')
    await nameField.fill('not-quite')
    await expect(confirm).toBeDisabled()
    await nameField.fill((await nameField.getAttribute('placeholder')) ?? '')
    await expect(confirm).toBeEnabled()
    await confirm.click()

    await expect(page.getByText('Ownership transferred')).toBeVisible()
    // The old owner is replaced to the Overview, which now treats them as a Security admin.
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
    await expect(page.getByRole('link', { name: 'Members' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'New policy' })).toBeVisible()
  })

  test('no "owner only" toast shows after a transfer @regression', async ({ team }) => {
    const page = await team.as('owner')
    await openDangerZone(page, team)
    await page.getByRole('button', { name: 'Transfer ownership' }).click()
    const dialog = page.getByRole('dialog', { name: 'Transfer ownership' })
    await dialog.getByRole('combobox', { name: 'New owner' }).click()
    await page.getByRole('option', { name: /Secadmin|security_admin/i }).click()
    const nameField = dialog.getByLabel('Type the workspace name to confirm')
    await nameField.fill((await nameField.getAttribute('placeholder')) ?? '')
    await dialog.getByRole('button', { name: 'Transfer ownership' }).click()

    await expect(page.getByText('Ownership transferred')).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
    // Give the refreshed workspace list time to land, then make sure the route guard stayed quiet.
    await expect(page.getByRole('button', { name: 'New policy' })).toBeVisible()
    await page.waitForTimeout(1000)
    await expect(page.getByText('Only the workspace owner can open this page')).toHaveCount(0)
  })

  test('cancelling and reopening the dialog starts with an empty form @regression', async ({ team }) => {
    const page = await team.as('owner')
    await openDangerZone(page, team)
    await page.getByRole('button', { name: 'Transfer ownership' }).click()
    let dialog = page.getByRole('dialog', { name: 'Transfer ownership' })
    await dialog.getByRole('combobox', { name: 'New owner' }).click()
    await page.getByRole('option', { name: /Secadmin|security_admin/i }).click()
    const nameField = dialog.getByLabel('Type the workspace name to confirm')
    await nameField.fill((await nameField.getAttribute('placeholder')) ?? '')
    await expect(dialog.getByRole('button', { name: 'Transfer ownership' })).toBeEnabled()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()

    await page.getByRole('button', { name: 'Transfer ownership' }).click()
    dialog = page.getByRole('dialog', { name: 'Transfer ownership' })
    await expect(dialog.getByLabel('Type the workspace name to confirm')).toHaveValue('')
    await expect(dialog.getByRole('button', { name: 'Transfer ownership' })).toBeDisabled()
  })

  test('the dialog stays labelled and typed confirmation stays required @a11y', async ({ team }) => {
    const page = await team.as('owner')
    await openDangerZone(page, team)
    await page.getByRole('button', { name: 'Transfer ownership' }).click()

    const dialog = page.getByRole('dialog', { name: 'Transfer ownership' })
    await expect(dialog).toHaveAccessibleName('Transfer ownership')
    await expect(dialog.getByRole('combobox', { name: 'New owner' })).toBeVisible()
    await expect(dialog.getByLabel('Type the workspace name to confirm')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled()

    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('button', { name: 'Transfer ownership' })).toBeFocused()
  })

  test('the dialog controls reach a 44px tap target on a phone @mobile', async ({ team }) => {
    const page = await team.as('owner')
    await openDangerZone(page, team)
    await page.getByRole('button', { name: 'Transfer ownership' }).click()

    const dialog = page.getByRole('dialog', { name: 'Transfer ownership' })
    await dialog.getByRole('combobox', { name: 'New owner' }).click()
    await page.getByRole('option', { name: /Secadmin|security_admin/i }).click()
    for (const control of [dialog.getByRole('combobox', { name: 'New owner' }), dialog.getByLabel('Type the workspace name to confirm'), dialog.getByRole('button', { name: 'Cancel' }), dialog.getByRole('button', { name: 'Transfer ownership' })]) {
      const box = await control.boundingBox()
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
    }
  })
})
