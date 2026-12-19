import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'App settings are drawn by the mock client.')

const section = (page: Page, name: string) => page.getByRole('region', { name })
const versionLabel = /^(v\d+\.\d+\.\d+|dev \([0-9a-f]{7,}\))$/

test.describe('Installation settings sections', () => {
  test('About has the version, basic health and release notes, and none of the account fields @smoke', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { path: '?settings=about', shell: false })
    const content = settingsDialog(page).getByRole('tabpanel', { name: 'About' })

    await expect(content.getByRole('heading', { name: 'Appearance' })).toHaveCount(0)
    await expect(content.getByRole('button', { name: 'Upload photo', exact: true })).toHaveCount(0)
    await expect(content.getByRole('button', { name: 'Change password' })).toHaveCount(0)
    await expect(content.getByLabel('Name', { exact: true })).toHaveCount(0)
    await expect(content.getByText('alex@example.com')).toHaveCount(0)

    const about = section(page, 'This installation')
    await expect(about).toContainText('Local demo mode')
    await expect(about.getByText(versionLabel)).toBeVisible()
    await about.getByRole('button', { name: 'Open What’s new', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings.getByRole('heading', { level: 2, name: 'What’s new' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}$`))
  })

  test('keeps developer .env instructions out of a production build @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock' || Boolean(process.env.E2E_DEV_SERVER), 'The mock project serves a production build')
    await fakePlatformAdmin(page)
    await openMockWorkspace(page, { path: '?settings=admin-server', shell: false })
    await expect(settingsDialog(page).getByRole('heading', { name: 'Server', exact: true })).toBeVisible()

    await expect(page.getByText(/apps\/client\/\.env/)).toHaveCount(0)
    await expect(page.getByText(/apps\/backend\/\.env/)).toHaveCount(0)
  })
})
