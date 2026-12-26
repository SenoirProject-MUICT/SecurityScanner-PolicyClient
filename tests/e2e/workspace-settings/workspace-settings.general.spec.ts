import { expect, test } from '../support/fixtures'
import { settingsPath } from './support'

test.describe('appearance', () => {
  test('Light, Dark and System are in General and apply at once @smoke @a11y', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    const group = page.getByRole('radiogroup', { name: 'Theme' })
    await expect(group.getByRole('radio')).toHaveCount(3)
    await group.getByRole('radio', { name: 'Dark' }).check({ force: true })
    await expect(page.locator('html')).toHaveClass(/dark/)
    await group.getByRole('radio', { name: 'Light' }).check({ force: true })
    await expect(page.locator('html')).not.toHaveClass(/dark/)
    await page.reload()
    await expect(group.getByRole('radio', { name: 'Light' })).toBeChecked()
  })

  test('arrow keys move between the choices @a11y', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    const group = page.getByRole('radiogroup', { name: 'Theme' })
    await group.getByRole('radio', { name: 'Light' }).check({ force: true })
    await group.getByRole('radio', { name: 'Light' }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(group.getByRole('radio', { name: 'Dark' })).toBeChecked()
  })
})

test.describe('name', () => {
  test('leaving with an unsaved name asks before discarding @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    await page.getByLabel('Workspace name').fill('Renamed workspace')
    await expect(page.getByText('Unsaved changes')).toBeVisible()
    await page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('link', { name: 'Members', exact: true }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Keep editing' }).click()
    await expect(page.getByLabel('Workspace name')).toHaveValue('Renamed workspace')
    await page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('link', { name: 'Members', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible()
  })

  test('saving the name works @smoke', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    await page.getByLabel('Workspace name').fill('Renamed workspace')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Workspace settings saved')).toBeVisible()
    await expect(page.getByText('Unsaved changes')).toHaveCount(0)
  })
})

test.describe('danger zone', () => {
  test('delete needs the workspace name typed first @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'danger'))
    await page.getByRole('button', { name: 'Delete workspace' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete workspace' })
    await expect(dialog.getByRole('button', { name: 'Delete workspace' })).toBeDisabled()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Transfer ownership' })).toBeVisible()
  })
})
