import { fakePlatformAdmin } from '../support/admin'
import { companyHttp, companyHttps, serveCompanyAddress } from '../support/company-server'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Uses fixed server responses and a different browser address.')

test.describe('unencrypted address', () => {
  test.use({ baseURL: companyHttp })

  test('shows both configured addresses and the connection, and can retry a failed load @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttp)
    await fakePlatformAdmin(page)
    let respond = false
    await page.route('**/api/v1/platform/server', (route) => route.fulfill({
      status: respond ? 200 : 503,
      headers: { 'access-control-allow-origin': '*' },
      json: respond ? {
        installKind: 'server', connection: 'http', appUrl: 'http://company.example', apiUrl: 'http://company.example/api/v1',
      } : { detail: 'Unavailable' },
    }))
    await openMockWorkspace(page, { path: '?settings=admin-server', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Couldn’t load the server details', { exact: true })).toBeVisible()
    respond = true
    await dialog.getByRole('button', { name: 'Try again' }).click()
    await expect(dialog.getByText('http://company.example', { exact: true })).toBeVisible()
    await expect(dialog.getByText('http://company.example/api/v1', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Not encrypted', { exact: true })).toBeVisible()
    const alternateAddress = /You opened Zentra at http:\/\/zentra\.test/
    await expect(dialog.locator('#settings-row-zentra-address').getByText(alternateAddress)).toBeVisible()
    const emailStatus = dialog.getByRole('button', { name: 'Email: Can’t use' })
    await emailStatus.click()
    await expect(page.getByRole('tooltip')).toHaveText('Email needs encryption, so the key of your email service stays secret.')
  })
})

test.describe('encrypted address', () => {
  test.use({ baseURL: companyHttps })

  test('shows the configured certificate type on HTTPS @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttps)
    await fakePlatformAdmin(page)
    await page.route('**/api/v1/platform/server', (route) => route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { installKind: 'server', connection: 'auto', appUrl: companyHttps, apiUrl: `${companyHttps}/api/v1` },
    }))
    await openMockWorkspace(page, { path: '?settings=admin-server', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Encrypted', { exact: true })).toBeVisible()
    await expect(dialog.getByText('The certificate renews by itself.')).toBeVisible()
    await expect(dialog.getByText('Off until then', { exact: true })).toHaveCount(0)
  })
})

test('a company server opened on localhost does not show an encrypted or unencrypted warning @regression', async ({ page }) => {
  await fakePlatformAdmin(page)
  await page.route('**/api/v1/platform/server', (route) => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: { installKind: 'server', connection: 'http', appUrl: companyHttp, apiUrl: `${companyHttp}/api/v1` },
  }))
  await openMockWorkspace(page, { path: '?settings=admin-server', shell: false })

  const dialog = settingsDialog(page)
  await expect(dialog.getByText('This computer only', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Not encrypted', { exact: true })).toHaveCount(0)
  await expect(dialog.getByText('Encrypted', { exact: true })).toHaveCount(0)
})
