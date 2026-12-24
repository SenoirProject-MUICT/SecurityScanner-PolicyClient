import { expect, test } from '../support/fixtures'
import { fakePlatformAdmin } from '../support/admin'
import { connectDialog } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The mock client creates the GitHub App in place.')

const noPlatformGithub = { github: { connected: false, source: null, app: null, target: null, manageUrl: null, canReplace: false } } as const

async function openPicker(page: import('@playwright/test').Page) {
  await settingsDialog(page).getByRole('button', { name: 'Connect GitHub', exact: true }).click()
  return connectDialog(page)
}

test.describe('Connect GitHub picker', () => {
  test('choosing an organization shows its field, focused @smoke', async ({ page }) => {
    await fakePlatformAdmin(page, noPlatformGithub)
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = await openPicker(page)
    await expect(dialog.getByLabel('Organization name')).toHaveCount(0)

    await dialog.getByRole('button', { name: 'Register it under an organization instead' }).click()
    const field = dialog.getByLabel('Organization name')
    await expect(field).toBeVisible()
    await expect(field).toBeFocused()
  })

  test('checks the organization name when Continue is chosen @regression', async ({ page }) => {
    await fakePlatformAdmin(page, noPlatformGithub)
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = await openPicker(page)
    await dialog.getByRole('button', { name: 'Register it under an organization instead' }).click()
    const field = dialog.getByLabel('Organization name')

    await dialog.getByRole('button', { name: 'Continue to GitHub' }).click()
    await expect(dialog.getByRole('alert')).toHaveText('Enter the organization’s GitHub name.')
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(field).toBeFocused()

    for (const bad of ['-acme', 'acme-', 'ac--me', 'ac me', 'a'.repeat(40)]) {
      await field.fill(bad)
      await dialog.getByRole('button', { name: 'Continue to GitHub' }).click()
      await expect(dialog.getByRole('alert')).toHaveText('Use the organization’s GitHub name, like acme-security.')
    }
    await expect(dialog).toBeVisible()
  })

  test('Enter in the field continues and submits the organization manifest @regression', async ({ page }) => {
    const { calls } = await fakePlatformAdmin(page, { ...noPlatformGithub, githubManifest: () => ({ status: 200, body: { postUrl: '', manifest: {} } }) })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = await openPicker(page)
    await dialog.getByRole('button', { name: 'Register it under an organization instead' }).click()
    await dialog.getByLabel('Organization name').fill('acme-security')
    await dialog.getByLabel('Organization name').press('Enter')

    await expect.poll(() => calls.githubManifests).toEqual([{ target: 'organization', organization: 'acme-security' }])
    await expect(dialog).toHaveCount(0)
  })

  test('submits a personal account by default @regression', async ({ page }) => {
    const { calls } = await fakePlatformAdmin(page, { ...noPlatformGithub, githubManifest: () => ({ status: 200, body: { postUrl: '', manifest: {} } }) })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = await openPicker(page)
    await dialog.getByRole('button', { name: 'Continue to GitHub' }).click()

    await expect.poll(() => calls.githubManifests).toEqual([{ target: 'personal' }])
    await expect(dialog).toHaveCount(0)
  })

  test('a server that cannot read the app is reported with a way to retry @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '/workspace-management?section=integrations', githubApp: 'unavailable', shell: false })
    const region = page.getByRole('region', { name: 'GitHub', exact: true })
    await expect(region.getByText('Can’t read the GitHub connection')).toBeVisible()
    await expect(region.getByText('The connected GitHub App could not be read right now. Try again in a moment.')).toBeVisible()
    await expect(region.getByRole('button', { name: 'Try again' })).toBeVisible()
  })
})
