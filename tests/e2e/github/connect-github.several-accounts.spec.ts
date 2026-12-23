import type { Page } from '@playwright/test'
import { OUT_OF_DATE_AFTER_MS } from '../../../apps/client/src/libs/repositories/sync-health'
import { horizontalOverflow } from '../support/app'
import { connectGithub } from '../support/code-review'
import { expect, test, type Team } from '../support/fixtures'
import { githubRegion, seedSecondAccount } from '../support/github'

test.skip(({ mode }) => mode !== 'mock', 'The server takes one account per workspace; only the mock can seed a second one.')

const first = 'acme-labs'
const second = 'northwind-legacy'
const accounts = (page: Page) => githubRegion(page).getByRole('listitem')
const account = (page: Page, login: string) => accounts(page).filter({ hasText: login })
const repositories = (page: Page) => page.getByRole('region', { name: 'Repositories' })
const syncMenu = (page: Page) => page.getByRole('main').getByRole('button', { name: /^(Synced|Syncing|Not synced|GitHub|\d+ repositor)/ })

async function twoAccounts(team: Team, options: { status?: string; age?: number; viewport?: { width: number; height: number } } = {}) {
  const page = await connectGithub(team, options.viewport)
  await seedSecondAccount(page, team.workspaceId, { login: second, status: options.status, age: options.age })
  await page.reload()
  return page
}

const openSettings = (page: Page, team: Team) => page.goto(`/${team.workspaceId}/workspace-management?section=integrations`)

test.describe('A workspace with two GitHub accounts', () => {
  test('lists both accounts in settings, each with its own actions @smoke', async ({ team }) => {
    const page = await twoAccounts(team)
    await openSettings(page, team)

    await expect(accounts(page)).toHaveCount(2)
    for (const login of [first, second]) {
      await expect(account(page, login)).toContainText('Organization')
      await expect(account(page, login)).toContainText(/Connected since .+ · 3 repositories/)
      await expect(account(page, login).getByRole('link', { name: `Manage ${login} on GitHub, opens in a new tab` })).toHaveAttribute('rel', 'noopener noreferrer')
      await expect(account(page, login).getByRole('button', { name: `Disconnect ${login}…` })).toBeVisible()
    }
    await expect(githubRegion(page).getByText(/New workspaces use one account\./)).toBeVisible()
  })

  for (const [target, kept] of [[second, first], [first, second]] as const) {
    test(`disconnects only ${target} from its own button @regression`, async ({ team }) => {
      const page = await twoAccounts(team)
      await openSettings(page, team)

      await account(page, target).getByRole('button', { name: `Disconnect ${target}…` }).click()
      const dialog = page.getByRole('alertdialog', { name: 'Disconnect GitHub?' })
      await expect(dialog).toContainText(`${target} will be disconnected.`)
      await expect(dialog).not.toContainText(kept)
      await expect(dialog).toContainText('This permanently deletes, for its repositories, the imported pull requests')
      await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click()

      await expect(accounts(page)).toHaveCount(1)
      await expect(account(page, kept)).toBeVisible()
      await expect(account(page, kept).getByText(kept, { exact: true })).toBeFocused()
      await expect(githubRegion(page).getByText(/New workspaces use one account\./)).toHaveCount(0)
    })
  }

  test('returns focus to the button that opened the dialog on Escape @a11y', async ({ team }) => {
    const page = await twoAccounts(team)
    await openSettings(page, team)
    const button = account(page, second).getByRole('button', { name: `Disconnect ${second}…` })

    await button.click()
    await expect(page.getByRole('alertdialog')).toBeVisible()
    await page.keyboard.press('Escape')

    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(button).toBeFocused()
    await expect(accounts(page)).toHaveCount(2)
  })

  test('lists and counts the repositories of both accounts @smoke', async ({ team }) => {
    const page = await twoAccounts(team)

    await expect(page.getByText('10 open pull requests across 6 repositories.')).toBeVisible()
    await expect(page.getByRole('tab', { name: /^Repositories 6/ })).toBeVisible()
    await expect(page.getByRole('tab', { name: /^Open 10/ })).toBeVisible()
    await expect(repositories(page).getByRole('link')).toHaveCount(6)
    await expect(repositories(page).getByRole('link').filter({ hasText: 'legacy-payments-api' })).toBeVisible()
  })

  test('counts the merged pull requests of both accounts @regression', async ({ team }) => {
    const page = await connectGithub(team)
    const merged = page.getByRole('tab', { name: /^Merged \d+/ })
    await expect(merged).toBeVisible()
    const one = Number((await merged.innerText()).match(/\d+/)![0])
    expect(one).toBeGreaterThan(0)

    await seedSecondAccount(page, team.workspaceId, { login: second })
    await page.reload()

    await expect(page.getByRole('tab', { name: new RegExp(`^Merged ${one * 2} `) })).toBeVisible()
  })

  test('syncs both accounts from one button @regression', async ({ team }) => {
    const page = await twoAccounts(team, { age: 2 * OUT_OF_DATE_AFTER_MS })
    await expect(syncMenu(page)).toHaveAttribute('data-stale', 'true')

    await page.getByRole('main').getByRole('button', { name: 'Sync now' }).click()

    // The mock loses one repository on each connection's first sync, so two failures mean two syncs.
    await expect(syncMenu(page)).toHaveText(/2 repositories failed to sync/)
  })

  test('links from the sync menu to settings instead of disconnecting there @regression', async ({ team }) => {
    const page = await twoAccounts(team)
    await syncMenu(page).click()
    const menu = page.getByRole('menu')

    await expect(menu).toContainText(first)
    await expect(menu).toContainText(second)
    for (const login of [first, second]) {
      await expect(menu.getByRole('menuitem', { name: `Manage ${login} on GitHub` })).toHaveAttribute('href', /installations/)
    }
    await expect(menu.getByRole('menuitem', { name: /Disconnect/ })).toHaveCount(0)

    await menu.getByRole('menuitem', { name: 'GitHub settings' }).click()

    await expect(page).toHaveURL(/workspace-management\?section=integrations/)
    await expect(accounts(page)).toHaveCount(2)
  })

  test('adds repositories to the account chosen @regression', async ({ team }) => {
    const page = await twoAccounts(team)

    await page.getByRole('button', { name: 'Add repositories' }).click()
    await page.getByRole('menuitem', { name: second }).click()

    await expect(page.getByRole('dialog')).toContainText('legacy-docs-site')
  })

  test('says which account is suspended @regression', async ({ team }) => {
    const page = await twoAccounts(team, { status: 'suspended' })

    await expect(page.getByRole('status', { name: 'Sync problem' })).toContainText(`GitHub suspended ${second}.`)
    await openSettings(page, team)
    await expect(account(page, second)).toContainText('Suspended on GitHub · 3 repositories')
    await expect(account(page, second).getByRole('link', { name: `Unsuspend ${second} on GitHub, opens in a new tab` })).toBeVisible()
    await expect(account(page, first)).toContainText('Connected since')
  })

  test('keeps each account’s Disconnect a full-width 44px target on a phone @mobile', async ({ team }) => {
    const page = await twoAccounts(team, { viewport: { width: 390, height: 844 } })
    await openSettings(page, team)

    for (const login of [first, second]) {
      const row = (await account(page, login).boundingBox())!
      const button = (await account(page, login).getByRole('button', { name: `Disconnect ${login}…` }).boundingBox())!
      expect(button.height).toBeGreaterThanOrEqual(44)
      expect(Math.abs(button.width - row.width)).toBeLessThanOrEqual(1)
      const manage = (await account(page, login).getByRole('link').boundingBox())!
      expect(manage.height).toBeGreaterThanOrEqual(44)
    }
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
