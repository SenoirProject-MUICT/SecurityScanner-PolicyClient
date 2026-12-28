import { fakePlatformAdmin } from '../support/admin'
import { companyHttp, companyHttps, serveCompanyAddress } from '../support/company-server'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { enterSetupCode, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client at local and company addresses.')

test('localhost setup and sign-in have no warning @regression', async ({ page }) => {
  await openSetup(page)
  await expect(page.getByRole('heading', { name: 'Enter your setup code' })).toBeVisible()
  await expect(page.getByText('Not encrypted', { exact: true })).toHaveCount(0)
  await page.evaluate(() => localStorage.setItem('zentra.mock.setup', 'done'))
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  await expect(page.getByText('Not encrypted', { exact: true })).toHaveCount(0)
})

test.describe('unencrypted company address', () => {
  test.use({ baseURL: companyHttp })

  test('warns before entering a code or creating an owner account @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttp)
    await openSetup(page)
    await expect(page.getByText('Others on this network can read the code and the password you choose next.')).toBeVisible()
    await page.getByRole('button', { name: 'What you can do' }).click()
    await expect(page.getByText('sudo zentra address', { exact: true })).toBeVisible()
    await enterSetupCode(page)
    await expect(page.getByText('Others on this network can read your password and everything you open.')).toBeVisible()
  })

  test('sign-in shows the warning before a password is entered @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttp)
    await page.goto('/login')
    await expect(page.getByText('Not encrypted', { exact: true })).toBeVisible()
    await expect(page.getByText(/Authentication is securely handled/)).toHaveCount(0)
    await page.getByRole('button', { name: 'What you can do' }).click()
    await expect(page.getByText('Ask your platform owner to turn on encryption.')).toBeVisible()
    await page.goto('/login?mode=create')
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()
    await expect(page.getByText('Not encrypted', { exact: true })).toBeVisible()
  })

  test('a signed-in non-owner has no warning card @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttp)
    await fakePlatformAdmin(page, { isPlatformOwner: false })
    await openMockWorkspace(page)
    await expect(page.getByRole('button', { name: 'Got it', exact: true })).toHaveCount(0)
  })

  test('Got it dismisses the owner card and is remembered after reload @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttp)
    await fakePlatformAdmin(page)
    const { workspaceId } = await openMockWorkspace(page)
    await page.getByRole('button', { name: 'Got it', exact: true }).click()
    await expect(page.getByText('Kept in Settings, Server')).toBeVisible()
    await page.reload()
    await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Got it', exact: true })).toHaveCount(0)

    await page.evaluate(() => {
      const authKey = 'policy-desk.mock-auth.v1'
      const workspacesKey = 'policy-desk.mock-workspaces.v1'
      const previous = JSON.parse(localStorage.getItem(authKey) ?? '{}')
      const account = { ...previous, id: 'another-platform-owner' }
      const workspace = JSON.parse(localStorage.getItem(workspacesKey) ?? '{}')
      workspace.members = workspace.members.map((member: { userId: string }) =>
        member.userId === previous.id ? { ...member, userId: account.id } : member)
      localStorage.setItem(authKey, JSON.stringify(account))
      localStorage.setItem(workspacesKey, JSON.stringify(workspace))
    })
    await page.reload()
    await expect(page.getByRole('button', { name: 'Got it', exact: true })).toBeVisible()

    const otherAddress = 'http://other-zentra.test'
    await serveCompanyAddress(page, otherAddress)
    await page.goto(`${otherAddress}/${workspaceId}`)
    await expect(page.getByRole('button', { name: 'Got it', exact: true })).toBeVisible()
  })
})

test.describe('encrypted company address', () => {
  test.use({ baseURL: companyHttps })

  test('an owner on HTTPS has no warning @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttps)
    await fakePlatformAdmin(page)
    await openMockWorkspace(page)
    await expect(page.getByText('Not encrypted', { exact: true })).toHaveCount(0)
  })
})
