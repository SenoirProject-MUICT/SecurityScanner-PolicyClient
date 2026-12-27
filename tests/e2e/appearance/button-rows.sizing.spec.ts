import type { Locator } from '@playwright/test'
import { connectGithub } from '../support/code-review'
import { expect, test } from '../support/fixtures'
import { joinCodesButton, joinCodesPanel } from '../support/team-page'
import { settingsPath } from '../workspace-settings/support'

test.skip(({ mode }) => mode !== 'mock', 'Styling does not depend on the API; these run against the mock client.')

// Computed values, so a dialog that is still zooming in does not change them.
function sizeOf(button: Locator) {
  return button.evaluate((element) => {
    const style = getComputedStyle(element)
    return { height: style.height, radius: style.borderRadius, fontSize: style.fontSize }
  })
}

test.describe('Buttons that sit side by side', () => {
  test('Copy code and Revoke on a new join code are the same size @regression', async ({ team }) => {
    const page = await team.as('admin')
    await page.goto(settingsPath(team.workspaceId, 'members'))
    await joinCodesButton(page).click()
    const panel = joinCodesPanel(page)
    await panel.getByRole('button', { name: 'Create join code' }).click()
    const row = panel.getByRole('listitem').filter({ hasText: 'New' })
    const copy = row.getByRole('button', { name: 'Copy code' })
    await expect(copy).toBeVisible()

    expect(await sizeOf(copy)).toEqual(await sizeOf(row.getByRole('button', { name: 'Revoke', exact: true })))
  })

  test('Unlink and Cancel in the repositories window are the same size @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await page.getByRole('button', { name: 'Add repositories' }).click()
    const dialog = page.getByRole('dialog', { name: 'Choose repositories' })
    await dialog.getByRole('checkbox', { checked: true }).first().uncheck()
    const unlink = dialog.getByRole('button', { name: /^Unlink / })
    await expect(unlink).toBeVisible()

    expect(await sizeOf(unlink)).toEqual(await sizeOf(dialog.getByRole('button', { name: 'Cancel' })))
  })
})
