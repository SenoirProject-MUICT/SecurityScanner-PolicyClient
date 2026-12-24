import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { seedConfiguredGithubApp, setOfferedAccounts, setAwaitingPermission } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { heading } from '../support/app'

test.skip(({ mode }) => mode !== 'mock', 'The mock client offers the accounts.')

const CHOOSE = '/repositories?github=choose&token=mock-choose'
const open = async (page: Page, accounts: '0' | '1' | '2' | 'many' = '2') => {
  await seedConfiguredGithubApp(page)
  await setOfferedAccounts(page, accounts)
  await openMockWorkspace(page, { path: CHOOSE })
}

test.describe('Choosing the account for a workspace', () => {
  test('asks one question and names the choice on one button @smoke @a11y', async ({ page }) => {
    await open(page)

    await expect(heading(page, 'Which GitHub account is this workspace for?')).toBeFocused()
    await expect(heading(page, 'Which GitHub account is this workspace for?')).toHaveCSS('outline-style', 'none')
    await expect(page.getByText(/^As .*ada-lovelace on GitHub, you can connect these accounts, which have Zentra installed\.$/)).toBeVisible()
    const group = page.getByRole('group', { name: 'Which GitHub account is this workspace for?' })
    // The personal account comes first, and nothing is chosen for the person.
    await expect(group.getByRole('radio')).toHaveCount(2)
    await expect(group.getByRole('radio').first()).toHaveAccessibleName(/^ada-lovelace Personal account · \d+ repositor/)
    await expect(group.getByRole('radio', { checked: true })).toHaveCount(0)

    const connect = page.getByRole('button', { name: 'Connect', exact: true })
    await expect(connect).toHaveAttribute('aria-disabled', 'true')
    await connect.press('Enter')
    await expect(page.getByText('Choose an account first.')).toBeVisible()

    await group.getByRole('radio', { name: /^acme-labs/ }).check()
    await expect(page.getByText(/^Everyone in E2E workspace will see pull requests from the \d+ repositories in acme-labs\.$/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Connect acme-labs' })).toHaveAccessibleDescription(/Everyone in E2E workspace/)
    await expect(page.getByRole('main').getByRole('button', { name: /^Connect/ })).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Use another GitHub account' })).toBeVisible()
  })

  test('shows the only account selected, and still waits for the button @regression', async ({ page }) => {
    await open(page, '1')

    await expect(heading(page, 'Connect ada-lovelace to this workspace?')).toBeVisible()
    await expect(page.getByText(/^As .*ada-lovelace on GitHub, this is the only account with Zentra installed that you can connect\.$/)).toBeVisible()
    await expect(page.getByRole('radio')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Connect ada-lovelace' })).toBeVisible()
    await expect(page.getByRole('tab', { name: /Repositories/ })).toHaveCount(0)
  })

  test('can search a long list @regression @a11y', async ({ page }) => {
    await open(page, 'many')

    await page.getByRole('searchbox', { name: 'Find an account' }).fill('payments')
    await expect(page.getByRole('radio')).toHaveCount(1)
    await expect(page.getByRole('radio', { name: /^payments-guild/ })).toBeVisible()
    await page.getByRole('searchbox', { name: 'Find an account' }).fill('zzz')
    await expect(page.getByText('No account matches “zzz”.')).toBeVisible()
  })

  test('offers the install step when no account can be connected @regression @a11y', async ({ page }) => {
    await open(page, '0')

    await expect(heading(page, 'None of your GitHub accounts can be connected')).toBeVisible()
    await expect(page.getByText('For an organization, you need to be its owner.', { exact: false })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Install Zentra on an account' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(heading(page, 'Review pull requests against your policies')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Connect GitHub' })).toBeFocused()
  })

  test('names an organization that still waits for the permission @regression', async ({ page }) => {
    await setAwaitingPermission(page, 'acme-labs')
    await open(page, '2')

    await expect(page.getByText('acme-labs can’t be connected yet: Zentra needs the Members permission there. The platform owner adds it in the GitHub App’s settings, then an owner of acme-labs approves it.')).toBeVisible()
    await expect(page.getByRole('radio', { name: /acme-labs/ })).toHaveCount(0)
  })

  test('says it is connecting, then shows the imports without a toast @regression @a11y', async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem('mock-delay:link-installation', '2000'))
    await open(page)
    await page.getByRole('radio', { name: /^acme-labs/ }).check()
    await page.getByRole('button', { name: 'Connect acme-labs' }).click()

    await expect(page.getByRole('button', { name: 'Connecting…' })).toHaveAttribute('aria-disabled', 'true')
    await expect(page.getByRole('radio').first()).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
    await expect(page.getByRole('status').filter({ hasText: 'Connecting acme-labs' })).toBeAttached()

    await expect(page.getByRole('status').filter({ hasText: /Importing pull requests from \d+ repositories/ })).toBeVisible()
    await expect(page.getByText('connected just now')).toBeVisible()
    await expect(heading(page, 'Repository')).toBeFocused()
    await expect(page.getByText('GitHub connected', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Choose repositories' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
  })
})
