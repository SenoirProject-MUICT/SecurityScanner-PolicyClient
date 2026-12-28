import { fakePlatformAdmin } from '../support/admin'
import { companyHttp, serveCompanyAddress } from '../support/company-server'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.use({ baseURL: companyHttp })
test.skip(({ mode }) => mode !== 'mock', 'Uses fixed server responses and a different browser address.')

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
  await expect(dialog.getByText(/You opened Zentra at http:\/\/zentra\.test/)).toBeVisible()
})
