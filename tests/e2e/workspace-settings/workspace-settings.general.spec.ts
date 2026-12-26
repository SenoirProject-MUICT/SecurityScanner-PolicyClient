import { expect, test } from '../support/fixtures'
import { settingsPath, tinyPng } from './support'

test.describe('banner', () => {
  test.beforeEach(({ mode }) => { test.skip(mode !== 'mock', 'Uploads go to the mock store; storage itself is covered by backend tests') })

  test('upload shows in the preview and in the sidebar, remove brings the initials back @smoke', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    const preview = page.getByTestId('banner-preview')
    await expect(preview.locator('img')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(0)

    await page.getByTestId('banner-input').setInputFiles({ name: 'banner.png', mimeType: 'image/png', buffer: tinyPng })
    await expect(preview.locator('img')).toBeVisible()
    await expect(page.getByText('Banner updated')).toBeVisible()
    await page.reload()
    await expect(preview.locator('img')).toBeVisible()
    // The sidebar workspace title shows the same image.
    await expect(page.locator('.app-sidebar-header img, [data-slot="sidebar-header"] img').first()).toBeVisible()

    await page.getByRole('button', { name: 'Remove' }).click()
    await expect(preview.locator('img')).toHaveCount(0)
    await expect(page.getByText('Banner removed')).toBeVisible()
  })

  test('a wrong type and a too-large file are explained and change nothing @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    const input = page.getByTestId('banner-input')
    await input.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
    await expect(page.getByRole('alert').filter({ hasText: 'Use a PNG, JPEG or WebP image.' })).toBeVisible()
    await input.setInputFiles({ name: 'huge.png', mimeType: 'image/png', buffer: Buffer.concat([tinyPng, Buffer.alloc(3 * 1024 * 1024)]) })
    await expect(page.getByRole('alert').filter({ hasText: /Choose one up to 2 MB/ })).toBeVisible()
    await expect(page.getByTestId('banner-preview').locator('img')).toHaveCount(0)
  })

  test('shows the server message when the server refuses the picture @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    await page.getByTestId('banner-input').setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('not a png') })
    await expect(page.getByRole('alert')).toHaveText('Workspace banner must be a PNG, JPEG, or WebP image.')
    await expect(page.getByTestId('banner-preview').locator('img')).toHaveCount(0)
  })
})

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
