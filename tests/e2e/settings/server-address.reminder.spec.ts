import { fakePlatformAdmin } from '../support/admin'
import { companyHttp, companyHttps, serveCompanyAddress } from '../support/company-server'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Uses fixed server responses and a different browser address.')

type ServerInfo = {
  installKind: 'server' | 'trial'
  connection: string
  appUrl: string
  apiUrl: string
  githubApp?: { homepageUrl: string; callbackUrl: string; webhookUrl: string | null }
}

async function serveServer(page: import('@playwright/test').Page, server: ServerInfo) {
  await page.route('**/api/v1/platform/server', (route) => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: server,
  }))
}

test.describe('address reminder on an IP address', () => {
  test.use({ baseURL: companyHttps })

  test('asks for a domain with a quiet reminder and shows the command under Show me how @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttps)
    await fakePlatformAdmin(page)
    await serveServer(page, {
      installKind: 'server',
      connection: 'own',
      appUrl: 'https://192.168.1.20',
      apiUrl: 'https://192.168.1.20/api/v1',
    })
    await openMockWorkspace(page, { path: '?settings=admin-server', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('You’re using an IP address.', { exact: true })).toBeVisible()
    await expect(dialog.getByText(/Add a domain so people get a normal address without a browser warning\./)).toBeVisible()
    await expect(dialog.getByText('This connection isn’t encrypted.', { exact: true })).toHaveCount(0)
    await expect(dialog.getByText('sudo zentra address')).toHaveCount(0)

    await dialog.getByRole('button', { name: 'Show me how' }).click()
    await expect(dialog.getByText('sudo zentra address', { exact: true })).toBeVisible()
    for (const line of [
      'Everyone signs in again.',
      'The old address sends people to the new one.',
      'Invite, reset and confirmation links you already sent stop working. Send them again. Join codes still work.',
      'The GitHub App needs new addresses. Zentra shows them afterwards.',
      'Tools that use an API key need the new address.',
      'Nothing changes until the new address works.',
    ]) {
      await expect(dialog.getByText(line, { exact: true })).toBeVisible()
    }
  })
})

test.describe('unencrypted reminder over HTTP', () => {
  test.use({ baseURL: companyHttp })

  test('shows the unencrypted line and the same domain steps @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttp)
    await fakePlatformAdmin(page)
    await serveServer(page, {
      installKind: 'server',
      connection: 'http',
      appUrl: 'http://192.168.1.20',
      apiUrl: 'http://192.168.1.20/api/v1',
    })
    await openMockWorkspace(page, { path: '?settings=admin-server', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('This connection isn’t encrypted.', { exact: true })).toBeVisible()
    await expect(dialog.getByText(/Passwords can be read on the network\./)).toBeVisible()
    await expect(dialog.getByText('You’re using an IP address.', { exact: true })).toHaveCount(0)

    await dialog.getByRole('button', { name: 'Show me how' }).click()
    await expect(dialog.getByText('To add a domain, run this on the server:', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Nothing changes until the new address works.', { exact: true })).toBeVisible()
  })
})

test.describe('HTTPS with a domain', () => {
  test.use({ baseURL: companyHttps })

  test('does not show the reminder @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttps)
    await fakePlatformAdmin(page)
    await serveServer(page, {
      installKind: 'server',
      connection: 'auto',
      appUrl: 'https://zentra.company.com',
      apiUrl: 'https://zentra.company.com/api/v1',
    })
    await openMockWorkspace(page, { path: '?settings=admin-server', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Encrypted', { exact: true })).toBeVisible()
    await expect(dialog.getByText('You’re using an IP address.')).toHaveCount(0)
    await expect(dialog.getByText('This connection isn’t encrypted.')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Show me how' })).toHaveCount(0)
  })
})

test('GitHub App settings shows the exact homepage and callback addresses to paste after an address change @regression', async ({ page }) => {
  await fakePlatformAdmin(page)
  await serveServer(page, {
    installKind: 'server',
    connection: 'auto',
    appUrl: 'https://zentra.company.com',
    apiUrl: 'https://zentra.company.com/api/v1',
    githubApp: {
      homepageUrl: 'https://zentra.company.com',
      callbackUrl: 'https://zentra.company.com/api/v1/integrations/github/callback',
      webhookUrl: 'https://zentra.company.com/api/v1/integrations/github/webhook',
    },
  })
  await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })

  const dialog = settingsDialog(page)
  await expect(dialog.getByText('Connected', { exact: true })).toBeVisible()
  const homepage = dialog.locator('#settings-row-github-homepage-address')
  await expect(homepage.getByText('Homepage address', { exact: true })).toBeVisible()
  await expect(homepage.getByText('https://zentra.company.com', { exact: true })).toBeVisible()
  const callback = dialog.locator('#settings-row-github-callback-address')
  await expect(callback.getByText('Callback address', { exact: true })).toBeVisible()
  await expect(callback.getByText('https://zentra.company.com/api/v1/integrations/github/callback', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Paste this on GitHub after Zentra’s address changes.')).toBeVisible()
})

test.describe('address reminder on a phone', () => {
  test.use({ baseURL: companyHttps })

  test('fits 390px with the reminder open and the GitHub addresses @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await serveCompanyAddress(page, companyHttps)
    await fakePlatformAdmin(page)
    await serveServer(page, {
      installKind: 'server',
      connection: 'own',
      appUrl: 'https://192.168.1.20',
      apiUrl: 'https://192.168.1.20/api/v1',
      githubApp: {
        homepageUrl: 'https://192.168.1.20',
        callbackUrl: 'https://192.168.1.20/api/v1/integrations/github/callback',
        webhookUrl: null,
      },
    })
    const { workspaceId } = await openMockWorkspace(page, { path: '?settings=admin-server', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('You’re using an IP address.', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Show me how' }).click()
    await expect(dialog.getByText('sudo zentra address', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

    await page.goto(`/${workspaceId}?settings=admin-github`)
    const github = settingsDialog(page)
    await expect(github.getByText('Homepage address', { exact: true })).toBeVisible()
    await expect(github.getByText('Callback address', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })
})
