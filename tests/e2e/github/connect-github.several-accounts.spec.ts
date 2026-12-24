import type { Page } from '@playwright/test'
import { OUT_OF_DATE_AFTER_MS } from '../../../apps/client/src/libs/repositories/sync-health'
import { horizontalOverflow } from '../support/app'
import { connectGithub } from '../support/code-review'
import { expect, test, type Team } from '../support/fixtures'
import { seedMockWorkspaces } from '../support/mock-workspaces'
import { navLink, workspaceMenuButton } from '../support/sidebar'
import { githubRegion, seedSecondAccount } from '../support/github'

test.skip(({ mode }) => mode !== 'mock', 'The server takes one account per workspace; only the mock can seed a second one.')

const first = 'acme-labs'
const second = 'northwind-legacy'
const accounts = (page: Page) => githubRegion(page).getByRole('listitem')
const account = (page: Page, login: string) => accounts(page).filter({ hasText: login })
const repositories = (page: Page) => page.getByRole('region', { name: 'Repositories' })
const syncMenu = (page: Page) => page.getByRole('main').getByRole('button', { name: /^(Synced|Syncing|Not synced|GitHub|\d+ repositor)/ })

const toasts = (page: Page) => page.getByRole('region', { name: /Notifications/ })

/** How often each account was synced: the first, then the second. */
const syncCounts = (page: Page, team: Team) => page.evaluate((workspaceId) => {
  const record = JSON.parse(localStorage.getItem('policy-desk.repositories.v2')!)[workspaceId]
  return [record.syncCount, record.others[0].syncCount] as number[]
}, team.workspaceId)

async function twoAccounts(team: Team, options: { status?: string; syncError?: string; age?: number; viewport?: { width: number; height: number } } = {}) {
  const page = await connectGithub(team, options.viewport)
  await seedSecondAccount(page, team.workspaceId, { login: second, status: options.status, syncError: options.syncError, age: options.age })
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
      await expect(dialog).toContainText('scanner settings are kept, read-only until you connect them again')
      await expect(dialog).not.toContainText('permanently deletes')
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
    await expect(repositories(page).getByRole('link').filter({ hasText: 'legacy-policydesk-web' })).toBeVisible()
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

  test('tells apart two repositories with the same name @regression', async ({ team }) => {
    const page = await twoAccounts(team)
    const both = [`${first}/payments-api`, `${second}/payments-api`]

    for (const fullName of both) await expect(repositories(page).getByRole('link', { name: new RegExp(`^${fullName}, `) })).toBeVisible()
    await expect(repositories(page).getByRole('link', { name: /^policydesk-web, / })).toBeVisible()

    await page.getByRole('tab', { name: /^Open/ }).click()
    await page.getByRole('button', { name: /^Filters/ }).click()
    const filters = page.getByRole('dialog')
    for (const fullName of both) await expect(filters.getByRole('checkbox', { name: fullName })).toBeVisible()
    await filters.getByRole('checkbox', { name: both[1] }).click()
    await page.keyboard.press('Escape')

    await expect(page.getByRole('main').getByText(both[1]!, { exact: true })).not.toHaveCount(0)
    await expect(page.getByRole('main').getByText(both[0]!, { exact: true })).toHaveCount(0)
  })

  test('syncs only the account whose notice was used @regression', async ({ team }) => {
    const page = await twoAccounts(team, { syncError: 'GitHub did not answer.' })

    await page.getByRole('status', { name: 'Sync problem' }).getByRole('button', { name: 'Try again' }).click()

    await expect(page.getByRole('status', { name: 'Sync problem' })).toHaveCount(0)
    expect(await syncCounts(page, team)).toEqual([0, 1])
  })

  test('syncs an account unsuspended on GitHub since the page loaded @regression', async ({ team }) => {
    const page = await twoAccounts(team, { status: 'suspended' })
    await expect(page.getByRole('status', { name: 'Sync problem' })).toBeVisible()
    // What the unsuspend webhook does on the server; this page still holds "suspended".
    await page.evaluate((workspaceId) => {
      const store = JSON.parse(localStorage.getItem('policy-desk.repositories.v2')!)
      store[workspaceId].others[0].connection.status = 'active'
      localStorage.setItem('policy-desk.repositories.v2', JSON.stringify(store))
    }, team.workspaceId)

    await page.getByRole('main').getByRole('button', { name: 'Sync now' }).click()

    await expect.poll(() => syncCounts(page, team)).toEqual([1, 1])
  })

  test('says which account was not synced while it stays suspended @regression', async ({ team }) => {
    const page = await twoAccounts(team, { status: 'suspended' })

    await page.getByRole('main').getByRole('button', { name: 'Sync now' }).click()

    await expect(toasts(page)).toContainText(`${second} is suspended on GitHub and was not synced.`)
    await expect(toasts(page)).not.toContainText('Sync complete')
    expect(await syncCounts(page, team)).toEqual([1, 0])
  })

  test('syncs nothing and says so when the accounts cannot be read again @regression', async ({ team }) => {
    const page = await twoAccounts(team)
    await expect(repositories(page)).toBeVisible()
    await page.evaluate(() => sessionStorage.setItem('mock-fail:repository-connections', '1'))

    await page.getByRole('main').getByRole('button', { name: 'Sync now' }).click()

    await expect(toasts(page)).toContainText('Could not sync')
    await expect(toasts(page)).not.toContainText('Sync complete')
    await expect(page.getByRole('main').getByRole('alert')).toContainText('The server is not responding.')
    await expect(page.getByRole('main').getByRole('button', { name: 'Sync now' })).toBeEnabled()
    expect(await syncCounts(page, team)).toEqual([0, 0])
  })

  test('returns focus to Add repositories after the dialog opened from its menu @a11y', async ({ team }) => {
    const page = await twoAccounts(team)
    const add = page.getByRole('button', { name: 'Add repositories' })

    await add.click()
    await page.getByRole('menuitem', { name: second }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')

    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(add).toBeFocused()
  })

  test('gives the menu items 44px targets on a phone @mobile', async ({ team }) => {
    const page = await twoAccounts(team, { viewport: { width: 390, height: 844 } })

    for (const trigger of [page.getByRole('button', { name: /^Add/ }), syncMenu(page)]) {
      await trigger.click()
      const items = page.getByRole('menuitem')
      await expect(items).not.toHaveCount(0)
      for (const item of await items.all()) await expect.poll(async () => (await item.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toHaveCount(0)
    }
  })

  for (const [state, breakApp] of [
    ['the server has no GitHub App', () => localStorage.removeItem('policy-desk.github-app.v1')],
    ['the app status cannot be read', () => sessionStorage.setItem('mock-github-app', 'unavailable')],
  ] as const) {
    test(`still lists and disconnects accounts when ${state} @regression`, async ({ team }) => {
      const page = await twoAccounts(team)
      await page.evaluate(breakApp)
      await openSettings(page, team)

      await expect(accounts(page)).toHaveCount(2)
      await expect(githubRegion(page).getByText(state.includes('no GitHub') ? /GitHub isn’t set up on this server/ : 'Can’t read the GitHub connection')).toBeVisible()
      await account(page, second).getByRole('button', { name: `Disconnect ${second}…` }).click()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect', exact: true }).click()

      await expect(accounts(page)).toHaveCount(1)
      await expect(account(page, first)).toBeVisible()
    })
  }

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

test('a sync still running in one workspace does not show in another @regression', async ({ page }) => {
  const ids = await seedMockWorkspaces(page, [{ name: 'Alpha', role: 'owner' }, { name: 'Beta', role: 'owner' }])
  for (const id of [ids.Beta!, ids.Alpha!]) {
    await page.goto(`/${id}/repositories?view=repositories`)
    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await expect(repositories(page)).toBeVisible()
  }
  const sync = page.getByRole('main').getByRole('button', { name: 'Sync now' })
  await page.evaluate(() => sessionStorage.setItem('mock-delay:sync', '60000'))
  await sync.click()
  await expect(sync).toBeDisabled()

  await workspaceMenuButton(page).click()
  await page.getByRole('menuitemradio', { name: 'Beta' }).click()
  await expect(page).toHaveURL(new RegExp(ids.Beta!))
  await navLink(page, 'Repository').click()

  await expect(sync).toBeEnabled()
})
