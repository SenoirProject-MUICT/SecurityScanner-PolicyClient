import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'App settings are drawn by the mock client.')

const section = (page: Page, name: string) => page.getByRole('region', { name })
const versionLabel = /^(v\d+\.\d+\.\d+|dev \([0-9a-f]{7,}\))$/

test.describe('App settings sections', () => {
  test('shows GitHub, Server and About, and none of the account fields @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '/app-settings' })
    const content = page.locator('.settings-page')

    await expect(content.getByRole('heading', { level: 1, name: 'App settings', exact: true })).toBeVisible()
    await expect(content.getByText('Settings for this Zentra installation. They apply to everyone who uses it, in every workspace.')).toBeVisible()
    for (const name of ['GitHub', 'Server', 'About']) await expect(section(page, name)).toBeVisible()

    await expect(content.getByRole('heading', { name: 'Appearance' })).toHaveCount(0)
    await expect(content.getByRole('button', { name: 'Upload photo', exact: true })).toHaveCount(0)
    await expect(content.getByRole('button', { name: 'Change password' })).toHaveCount(0)
    await expect(content.getByLabel('Name', { exact: true })).toHaveCount(0)
    await expect(content.getByText('alex@example.com')).toHaveCount(0)

    const server = section(page, 'Server')
    await expect(server).toContainText('Local demo mode')
    await expect(server).toContainText('Your policies and account stay in this browser.')

    const about = section(page, 'About')
    await expect(about.getByText(versionLabel)).toBeVisible()
    await about.getByRole('button', { name: 'What’s new', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings.getByRole('heading', { level: 2, name: 'What’s new' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
  })

  test('keeps developer .env instructions out of a production build @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock' || Boolean(process.env.E2E_DEV_SERVER), 'The mock project serves a production build')
    await openMockWorkspace(page, { path: '/app-settings' })

    await expect(page.getByText(/apps\/client\/\.env/)).toHaveCount(0)
    await expect(page.getByText(/apps\/backend\/\.env/)).toHaveCount(0)
  })
})
