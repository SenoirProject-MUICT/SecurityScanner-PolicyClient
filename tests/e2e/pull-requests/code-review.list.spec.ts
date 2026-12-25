import type { Page } from '@playwright/test'
import { OUT_OF_DATE_AFTER_MS } from '../../../apps/client/src/libs/repositories/sync-health'
import { horizontalOverflow } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'
import { githubRegion } from '../support/github'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample GitHub account.')

type Stored = { connection: { status: string; syncError: string | null; lastSyncedAt: string | null; repositories: { name: string; lastSyncedAt: string | null; syncStatus: string }[] } }

async function connect(team: Team) {
  const page = await team.as('admin')
  await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await expect(repositories(page)).toBeVisible()
  return page
}

/** Puts the mock connection into a state GitHub or the server could leave it in, then reloads. */
async function seed(page: Page, team: Team, change: { status?: string; syncError?: string; age?: number; unsynced?: string }) {
  await page.evaluate(({ workspaceId, change }) => {
    const key = 'policy-desk.repositories.v2'
    const store = JSON.parse(localStorage.getItem(key)!) as Record<string, Stored>
    const { connection } = store[workspaceId]
    if (change.status) connection.status = change.status
    if (change.syncError) connection.syncError = change.syncError
    if (change.age !== undefined) {
      const then = new Date(Date.now() - change.age).toISOString()
      connection.lastSyncedAt = then
      for (const repository of connection.repositories) if (repository.lastSyncedAt) repository.lastSyncedAt = then
    }
    for (const repository of connection.repositories) {
      if (repository.name === change.unsynced) Object.assign(repository, { lastSyncedAt: null, syncStatus: 'syncing' })
    }
    localStorage.setItem(key, JSON.stringify(store))
  }, { workspaceId: team.workspaceId, change })
  await page.reload()
}

const repositories = (page: Page) => page.getByRole('region', { name: 'Repositories' })
const row = (page: Page, name: string) => repositories(page).getByRole('link').filter({ hasText: name })
const syncMenu = (page: Page) => page.getByRole('main').getByRole('button', { name: /^(Synced|Syncing|Not synced|GitHub|\d+ repositor)/ })
const notice = (page: Page) => page.getByRole('status', { name: 'Sync problem' })
const keyError = 'The GitHub App private key on this server is not valid.'

test.describe('Repository list', () => {
  test('shows each open pull request count with the busiest repositories first @smoke', async ({ team }) => {
    const page = await connect(team)

    await expect(page.getByText('5 open pull requests across 3 repositories')).toBeVisible()
    await expect(repositories(page).getByRole('heading')).toHaveCount(0)
    await expect(repositories(page).getByRole('link')).toContainText(['payments-api', 'policydesk-web', 'infra-config'])
    await expect(row(page, 'policydesk-web')).toHaveAccessibleName(/2 open pull requests, 2 with failing checks, 1 draft/)
    await expect(row(page, 'infra-config')).toHaveAccessibleName(/1 open pull request,/)
    await expect(page.getByText('Synced', { exact: true })).toHaveCount(0)
    await expect(notice(page)).toHaveCount(0)
  })

  test('filters repositories by name @regression', async ({ team }) => {
    const page = await connect(team)
    const filter = page.getByRole('searchbox', { name: 'Filter repositories' })

    await filter.fill('pay')
    await expect(repositories(page).getByRole('link')).toHaveCount(1)
    await filter.fill('nothing-like-this')
    await expect(page.getByText('No repositories match “nothing-like-this”.')).toBeVisible()
  })

  for (const [age, isOld] of [[OUT_OF_DATE_AFTER_MS - 60_000, false], [OUT_OF_DATE_AFTER_MS + 60_000, true]] as const) {
    test(`${isOld ? 'warns just past' : 'stays quiet just inside'} the out-of-date limit @regression`, async ({ team }) => {
      const page = await connect(team)
      await seed(page, team, { age })

      await expect(row(page, 'payments-api')).toBeVisible()
      await expect(notice(page)).toHaveCount(0)
      if (isOld) await expect(syncMenu(page)).toHaveAttribute('data-stale', 'true')
      else await expect(syncMenu(page)).not.toHaveAttribute('data-stale', 'true')
    })
  }

  test('does not present old counts as current after a failed sync, and recovers @smoke', async ({ team }) => {
    const page = await connect(team)
    await seed(page, team, { syncError: keyError, age: 2 * OUT_OF_DATE_AFTER_MS })

    await expect(notice(page)).toContainText('Sync failed. These counts are from')
    await expect(notice(page)).toContainText(keyError)
    await expect(page.getByText(/5 open pull requests as of /)).toBeVisible()
    await expect(row(page, 'payments-api')).toHaveAccessibleName(/2 open pull requests, as of/)
    await expect(row(page, 'policydesk-web')).toHaveAccessibleName(/2 open pull requests, as of .+, 2 with failing checks/)

    await notice(page).getByRole('button', { name: 'Try again' }).click()

    await expect(notice(page)).toHaveCount(0)
    await expect(syncMenu(page)).toBeFocused()
    await expect(row(page, 'payments-api')).not.toHaveAccessibleName(/as of/)
  })

  test('speaks up only on the repository that failed to sync @regression', async ({ team }) => {
    const page = await connect(team)
    await syncMenu(page).click()
    await page.getByRole('menuitem', { name: 'Sync now' }).click()

    await expect(row(page, 'infra-config')).toContainText('GitHub denied access (403)')
    await expect(row(page, 'infra-config')).toHaveAccessibleName(/as of/)
    await expect(row(page, 'payments-api')).not.toHaveAccessibleName(/as of/)
    await expect(syncMenu(page)).toHaveText(/1 repository failed to sync/)
    await expect(notice(page)).toHaveCount(0)
  })

  test('says which repository is still syncing @regression', async ({ team }) => {
    const page = await connect(team)
    await seed(page, team, { unsynced: 'infra-config' })

    await expect(row(page, 'infra-config')).toContainText('Syncing')
    await expect(syncMenu(page)).toHaveText(/Syncing · 2 of 3 done/)
  })

  test('keeps the admin actions in the sync menu @smoke', async ({ team }) => {
    const page = await connect(team)
    await syncMenu(page).click()

    await expect(page.getByRole('menu')).toContainText('acme-labs')
    await expect(page.getByRole('menuitem', { name: 'Manage access on GitHub' })).toHaveAttribute('href', /installations/)
    await expect(page.getByRole('menuitem', { name: /Disconnect/ })).toHaveCount(0)
    await page.getByRole('menuitem', { name: 'GitHub settings' }).click()

    // Disconnecting lives in settings only.
    const disconnect = githubRegion(page).getByRole('button', { name: 'Disconnect acme-labs…' })
    await disconnect.click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('Scans, reviews, decisions and their history.')
    await expect(dialog).toContainText('Scanner settings, your policies and collected training samples are kept too.')
    await expect(dialog).toContainText('Zentra’s copies of pull requests and their diffs.')
    await expect(dialog).toContainText('Scanner API keys, until you revoke them')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(disconnect).toBeFocused()

    await disconnect.click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click()
    await expect(githubRegion(page).getByRole('button', { name: 'Connect GitHub' })).toBeFocused()
  })

  test('gives a member a suspended connection without admin actions @regression', async ({ team }) => {
    const page = await connect(team)
    await seed(page, team, { status: 'suspended' })
    await team.as('member')
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)

    await expect(notice(page)).toContainText('GitHub suspended this installation.')
    await expect(notice(page).getByRole('button')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Add repositories' })).toHaveCount(0)
    await syncMenu(page).click()
    await expect(page.getByRole('menu')).toContainText('Only the workspace owner can connect, sync, or disconnect GitHub.')
    await expect(page.getByRole('menuitem')).toHaveCount(0)
  })

  test('shows no Synced badge on a repository page @regression', async ({ team }) => {
    const page = await connect(team)
    await row(page, 'payments-api').click()

    await expect(page.getByRole('heading', { level: 1, name: /payments-api/ })).toBeVisible()
    await expect(page.getByText('Synced', { exact: true })).toHaveCount(0)
  })

  test('fits a phone screen when a sync has failed @mobile', async ({ team }) => {
    const page = await connect(team)
    await seed(page, team, { syncError: keyError, age: 2 * OUT_OF_DATE_AFTER_MS })

    await expect(notice(page).getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(row(page, 'policydesk-web')).toHaveAccessibleName(/2 open pull requests/)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
