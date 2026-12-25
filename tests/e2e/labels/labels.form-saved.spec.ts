import { heading } from '../support/app'
import { expect, test } from '../support/fixtures'
import { editButton, labelHeading, labelItems, nameField, openLabel } from '../support/labels'

test.describe('Saved label colour and description', () => {
  test('a new workspace can create its first label, and both are still there after a reload @smoke', async ({ team, mode }) => {
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/labels`)
    await expect(heading(page, 'Labels')).toBeVisible()
    // The mock client starts a workspace with a few labels; a real one has none.
    if (mode === 'mock') {
      await expect(labelItems(page)).toHaveCount(4)
      await page.getByRole('button', { name: 'New label' }).click()
    } else await page.getByRole('button', { name: 'Create a label' }).click()

    await nameField(page).fill('Privacy')
    await page.getByRole('radio', { name: 'Rose', exact: true }).check()
    await page.getByRole('textbox', { name: /When to use it/ }).fill('Personal data.')
    await page.getByRole('button', { name: 'Create label' }).click()
    await expect(labelHeading(page, 'Privacy')).toBeVisible()

    await page.reload()
    await expect(openLabel(page, 'Privacy')).toContainText('Personal data.')
    await editButton(page).click()
    await expect(page.getByRole('radio', { name: 'Rose', exact: true })).toBeChecked()
  })
})
