import type { Page } from '@playwright/test'
import { fakePlatformAdmin } from '../support/admin'
import { expect, test } from '../support/fixtures'
import { seedConfiguredGithubApp, setAppVisibility } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'
import { createOwner, enterSetupCode, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'The mock client holds the GitHub App state.')

const REGISTERS_ONLY = 'This only registers the app. Each workspace owner picks their own account and repositories.'
const region = (page: Page) => page.getByRole('region', { name: 'GitHub', exact: true })

async function toGithubStep(page: Page) {
  await openSetup(page)
  await enterSetupCode(page)
  await createOwner(page)
  await expect(heading(page, 'Connect GitHub')).toBeVisible()
}

test.describe('Registering the app', () => {
  test('the wizard asks for no account and hides the organization behind a small link @regression @a11y', async ({ page }) => {
    await toGithubStep(page)
    await expect(page.getByText(REGISTERS_ONLY)).toBeVisible()
    await expect(page.getByRole('radio')).toHaveCount(0)
    await expect(page.getByLabel('Organization name')).toHaveCount(0)

    const disclosure = page.getByRole('button', { name: 'Register it under an organization instead' })
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    await disclosure.click()
    await expect(page.getByLabel('Organization name')).toBeFocused()

    await page.getByRole('button', { name: 'Register it under my own account instead' }).click()
    await expect(page.getByLabel('Organization name')).toHaveCount(0)
    await page.getByRole('button', { name: 'Continue to GitHub' }).click()
    await expect(heading(page, 'GitHub is connected')).toBeVisible()
  })
})

test.describe('Platform GitHub App page', () => {
  test('shows the app and who can install it, without workspace sync or installations @smoke @a11y', async ({ page }) => {
    await fakePlatformAdmin(page)
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = settingsDialog(page)

    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Who can install it', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Any GitHub account', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Connected on', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Installed on', { exact: true })).toHaveCount(0)
    await expect(dialog.getByText('Sync health')).toHaveCount(0)
    await expect(dialog.getByRole('heading', { level: 2, name: 'GitHub App' })).toBeVisible()
  })

  test('a private app says who is limited, where to change it, and can be checked again @regression @a11y', async ({ page }) => {
    await fakePlatformAdmin(page, { github: { manageUrl: 'https://github.com/organizations/acme-security/settings/apps/zentra-acme-security/permissions' } })
    await setAppVisibility(page, 'private')
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = settingsDialog(page)

    await expect(dialog.getByText('Only acme-security can install this app')).toBeVisible()
    await expect(dialog.getByText('Make public', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('link', { name: /Open Advanced settings on GitHub/ })).toHaveAttribute('href', 'https://github.com/organizations/acme-security/settings/apps/zentra-acme-security/advanced')

    await page.evaluate(() => localStorage.setItem('zentra.mock.github.visibility', 'public'))
    await dialog.getByRole('button', { name: 'Check again' }).click()
    await expect(dialog.getByText('Any GitHub account', { exact: true })).toBeVisible()
  })

  test('an unanswered check claims neither and offers to check again @regression', async ({ page }) => {
    await fakePlatformAdmin(page)
    await setAppVisibility(page, 'unknown')
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    const dialog = settingsDialog(page)

    await expect(dialog.getByText('GitHub didn’t say. It may be rate limiting or unreachable.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Check again' })).toBeVisible()
    await expect(dialog.getByText(/can install this app/)).toHaveCount(0)
  })

  test('fits a phone @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await fakePlatformAdmin(page)
    await setAppVisibility(page, 'private')
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

    await expect(settingsDialog(page).getByRole('button', { name: 'Check again' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})

test.describe('A workspace picks its own account', () => {
  test('connects an account that is not the one the app is registered under @smoke', async ({ page }) => {
    await seedConfiguredGithubApp(page, { login: 'acme-labs' })
    await openMockWorkspace(page, { path: '/repositories?github=choose&token=mock-choose' })

    await expect(page.getByRole('button', { name: 'Connect acme-labs' })).toBeVisible()
    await page.getByRole('button', { name: 'Connect ada-lovelace' }).click()

    await expect(page.getByRole('tab', { name: /Repositories/ })).toBeVisible()
    await page.getByRole('tab', { name: /Repositories/ }).click()
    await expect(page.getByRole('tabpanel').getByTitle(/^ada-lovelace\//).first()).toBeVisible()
    await expect(page.getByRole('tabpanel').getByTitle(/^acme-labs\//)).toHaveCount(0)
  })

  test('never names the account the app is registered under before it is connected @regression', async ({ page }) => {
    await seedConfiguredGithubApp(page, { login: 'acme-labs' })
    await openMockWorkspace(page, { path: '/workspace-management?section=integrations' })

    await expect(region(page).getByText('Not connected', { exact: true })).toBeVisible()
    await expect(region(page).getByRole('button', { name: 'Connect GitHub' })).toBeVisible()
    await expect(region(page).getByText('acme-labs', { exact: true })).toHaveCount(0)
  })

  for (const path of ['/repositories', '/workspace-management?section=integrations']) {
    test(`says to ask the platform owner while the app is private, on ${path.split('?')[0]} @regression @a11y`, async ({ page }) => {
      await seedConfiguredGithubApp(page)
      await setAppVisibility(page, 'private')
      await openMockWorkspace(page, { path })

      await expect(page.getByText('This GitHub App is private, so you may not be able to pick your own account. Ask the platform owner to make it public.')).toBeVisible()
    })
  }

  test('says nothing about privacy when anyone can install the app @regression', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    await openMockWorkspace(page, { path: '/repositories' })

    await expect(page.getByRole('button', { name: 'Connect GitHub' })).toBeVisible()
    await expect(page.getByText(/This GitHub App is private/)).toHaveCount(0)
  })
})
