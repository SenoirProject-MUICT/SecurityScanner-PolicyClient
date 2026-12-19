import { expect, test } from '../support/fixtures'
import { connectDialog, connectGithubApp, githubRegion } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'The mock client creates the GitHub App in place.')

test.describe('Connect GitHub picker', () => {
  test('choosing an organization shows its field, focused @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=github', shell: false })
    await githubRegion(page).getByRole('button', { name: 'Connect GitHub', exact: true }).click()
    const dialog = connectDialog(page)
    await expect(dialog.getByLabel('Organization name')).toHaveCount(0)

    await dialog.getByRole('radio', { name: /An organization/ }).check()
    const field = dialog.getByLabel('Organization name')
    await expect(field).toBeVisible()
    await expect(field).toBeFocused()
  })

  test('checks the organization name when Continue is chosen @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=github', shell: false })
    await githubRegion(page).getByRole('button', { name: 'Connect GitHub', exact: true }).click()
    const dialog = connectDialog(page)
    await dialog.getByRole('radio', { name: /An organization/ }).check()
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

  test('Enter in the field continues, and a personal account is connected @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=github', shell: false })
    await githubRegion(page).getByRole('button', { name: 'Connect GitHub', exact: true }).click()
    const dialog = connectDialog(page)
    await dialog.getByRole('radio', { name: /An organization/ }).check()
    await dialog.getByLabel('Organization name').fill('acme-security')
    await dialog.getByLabel('Organization name').press('Enter')

    await expect(dialog.getByRole('heading', { name: 'GitHub is connected' })).toBeVisible()
    await expect(dialog.getByText('acme-security', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Organization', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('link', { name: 'Link repositories' })).toBeFocused()

    await dialog.getByRole('button', { name: 'Done' }).click()
    const region = githubRegion(page)
    await expect(region.getByText('Connected', { exact: true })).toBeVisible()
    await expect(region.getByText('acme-security', { exact: true })).toBeVisible()
    await expect(region.getByText('Zentra (acme-security)', { exact: true })).toBeVisible()
    await expect(region.getByRole('button', { name: 'Connect GitHub' })).toHaveCount(0)
  })

  test('connects a personal account by default @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=github', shell: false })
    await connectGithubApp(page)
    await expect(connectDialog(page).getByText('Personal', { exact: true })).toBeVisible()
    await connectDialog(page).getByRole('link', { name: 'Link repositories' }).click()
    await expect(page).toHaveURL(/\/repositories$/)
    await expect(page.getByRole('link').filter({ hasText: 'payments-api' })).toBeVisible()
  })

  test('replacing the app asks first, then connects the new account @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=github', shell: false })
    await connectGithubApp(page)
    await connectDialog(page).getByRole('button', { name: 'Done' }).click()

    const region = githubRegion(page)
    await region.getByRole('button', { name: 'Replace GitHub App' }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm.getByRole('heading', { name: 'Replace the GitHub app?' })).toBeVisible()
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(region.getByText('Personal', { exact: true })).toBeVisible()

    await region.getByRole('button', { name: 'Replace GitHub App' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Replace', exact: true }).click()
    const dialog = connectDialog(page)
    await expect(dialog.getByRole('heading', { name: 'Replace the GitHub app' })).toBeVisible()
    await dialog.getByRole('radio', { name: /An organization/ }).check()
    await dialog.getByLabel('Organization name').fill('acme-security')
    await dialog.getByRole('button', { name: 'Continue to GitHub' }).click()
    await expect(dialog.getByRole('heading', { name: 'GitHub is connected' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(region.getByText('acme-security', { exact: true })).toBeVisible()
    await expect(region.getByText('Organization', { exact: true })).toBeVisible()
  })

  test('a server that cannot read the app is reported with a way to retry @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=github', githubApp: 'unavailable', shell: false })
    const region = githubRegion(page)
    await expect(region.getByText('Can’t read the GitHub connection')).toBeVisible()
    await expect(region.getByText('The connected GitHub App could not be read right now. Try again in a moment.')).toBeVisible()
    await expect(region.getByRole('button', { name: 'Try again' })).toBeVisible()
  })
})
