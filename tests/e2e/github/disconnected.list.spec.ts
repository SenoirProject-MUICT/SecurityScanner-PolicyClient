import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { connectGithub } from '../support/code-review'
import { keptRepositories, seedDisconnected } from '../support/disconnected'
import { expect, test, type Team } from '../support/fixtures'
import { githubRegion } from '../support/github'

test.skip(({ mode }) => mode !== 'mock', 'The kept counts can only be seeded in the mock.')

const views = (page: Page) => page.getByRole('group', { name: 'Which repositories' })
const kept = (page: Page) => page.getByRole('list', { name: 'Disconnected repositories' })
const rows = (page: Page) => kept(page).getByRole('listitem')
const address = (team: Team, query = '?view=repositories&show=disconnected') => `/${team.workspaceId}/repositories${query}`

async function withHistory(team: Team, viewport?: { width: number; height: number }) {
  const page = await connectGithub(team, viewport)
  await seedDisconnected(page, team.workspaceId, keptRepositories)
  await page.reload()
  return page
}

/** Connects, keeps history, then disconnects the only account through Workspace settings. */
async function everythingDisconnected(team: Team) {
  const page = await connectGithub(team)
  await page.goto(`/${team.workspaceId}/workspace-management?section=integrations`)
  await githubRegion(page).getByRole('button', { name: 'Disconnect acme-labs…' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect', exact: true }).click()
  await expect(githubRegion(page).getByRole('button', { name: 'Connect GitHub' })).toBeVisible()
  await seedDisconnected(page, team.workspaceId, keptRepositories)
  return page
}

test.describe('The Disconnected repositories list', () => {
  test('is a switch in the Repositories tab, kept in the address @smoke', async ({ team }) => {
    const page = await withHistory(team)
    await page.goto(address(team, '?view=repositories'))
    await expect(views(page).getByRole('button', { name: /^Connected 3/ })).toHaveAttribute('aria-pressed', 'true')

    await views(page).getByRole('button', { name: /^Disconnected 4/ }).click()

    await expect(page).toHaveURL(/view=repositories&show=disconnected/)
    await expect(rows(page)).toHaveCount(4)
    await page.reload()
    await expect(rows(page)).toHaveCount(4)

    await views(page).getByRole('button', { name: /^Connected 3/ }).click()
    await expect(page).not.toHaveURL(/show=/)
    await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
  })

  test('opens from the address without a view too @regression', async ({ team }) => {
    const page = await withHistory(team)
    await page.goto(address(team, '?show=disconnected'))

    await expect(page.getByRole('tab', { name: /^Repositories/ })).toHaveAttribute('aria-selected', 'true')
    await expect(rows(page)).toHaveCount(4)
  })

  test('shows history size, account, date and reason, and links only rows with scans @regression', async ({ team }) => {
    const page = await withHistory(team)
    await page.goto(address(team))

    await expect(rows(page).nth(0)).toContainText('38 scans · 12 reviews · 2 on hold')
    await expect(rows(page).nth(0)).toContainText(/acme-labs · Disconnected Nov 4, 2026/)
    await expect(rows(page).nth(1)).toContainText('1 scan · 0 reviews')
    await expect(rows(page).nth(2)).toContainText('9 scans · 1 review')
    await expect(rows(page).nth(2)).toContainText(/acme-labs · Removed from the GitHub App Nov 4, 2026/)
    await expect(rows(page).nth(3)).toContainText('No scans were kept')
    await expect(rows(page).nth(0).getByRole('link')).toHaveAttribute('href', `/${team.workspaceId}/repositories/kept-0`)
    await expect(rows(page).nth(3).getByRole('link')).toHaveCount(0)
  })

  test('opens the kept history from a row @regression', async ({ team }) => {
    const page = await withHistory(team)
    await page.goto(address(team))

    await rows(page).nth(0).getByRole('link').click()

    await expect(page.getByRole('heading', { level: 1, name: 'payments-api' })).toBeVisible()
    await expect(page.getByRole('main')).toContainText('Disconnected Nov 4, 2026')
    await expect(page.getByRole('heading', { name: 'Repository not available' })).toHaveCount(0)
  })

  test('claims no disconnect when the connections could not be read @regression', async ({ team }) => {
    const page = await withHistory(team)
    await page.evaluate(() => sessionStorage.setItem('mock-fail:repository-connections', 'on'))
    await page.goto(address(team, ''))

    await expect(page.getByRole('main').getByRole('alert')).toContainText('The server is not responding.')
    await expect(rows(page)).toHaveCount(4)
    await expect(page.getByRole('main')).not.toContainText('is disconnected.')
    await expect(page.getByRole('button', { name: 'Connect GitHub' })).toHaveCount(0)
  })

  test('filters by name, and clears a search with no match @regression', async ({ team }) => {
    const page = await withHistory(team)
    await page.goto(address(team))
    const filter = page.getByRole('searchbox', { name: 'Filter disconnected repositories' })

    await filter.fill('PAYMENTS')
    await expect(rows(page)).toHaveCount(1)
    await filter.fill('gateway')
    await expect(page.getByRole('heading', { name: 'No repositories match “gateway”' })).toBeVisible()
    await page.getByRole('button', { name: 'Clear filter' }).click()

    await expect(rows(page)).toHaveCount(4)
    await expect(filter).toBeFocused()
  })

  test('shows the live list when nothing is disconnected @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await page.goto(address(team))

    await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
    await expect(views(page)).toHaveCount(0)
  })

  test('says when it cannot load, and tries again @regression', async ({ team }) => {
    const page = await withHistory(team)
    await page.evaluate(() => sessionStorage.setItem('e2e-history-fail', '1'))
    await page.goto(address(team))
    await expect(page.getByRole('heading', { name: 'Couldn’t load disconnected repositories' })).toBeVisible()

    await page.evaluate(() => sessionStorage.removeItem('e2e-history-fail'))
    await page.getByRole('button', { name: 'Try again' }).click()

    await expect(rows(page)).toHaveCount(4)
  })

  test('gives a reviewer the scans but no review counts @regression', async ({ team }) => {
    await withHistory(team)
    const page = await team.as('reviewer')
    await page.goto(address(team))

    await expect(rows(page).nth(0)).toContainText('38 scans')
    await expect(kept(page)).not.toContainText(/review|on hold/)
  })

  test('is the whole page when everything is disconnected @smoke', async ({ team }) => {
    const page = await everythingDisconnected(team)
    await page.goto(`/${team.workspaceId}/repositories`)

    await expect(page.getByText('acme-labs is disconnected. Connect it again and its repositories come back with this history.')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Kept history 4' })).toBeVisible()
    await expect(rows(page)).toHaveCount(4)
    await expect(page.getByRole('tab')).toHaveCount(0)

    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await expect(page.getByRole('tab', { name: /^Repositories/ })).toBeVisible()
  })

  test('tells everyone else to ask the owner @regression', async ({ team }) => {
    await everythingDisconnected(team)
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/repositories`)

    await expect(page.getByText(/^acme-labs is disconnected\. Ask .+, the workspace owner, to connect it again\.$/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Connect GitHub' })).toHaveCount(0)
    await expect(rows(page)).toHaveCount(4)
  })

  test('wraps long names on a phone with 44px switch targets @mobile', async ({ team }) => {
    const page = await withHistory(team, { width: 360, height: 780 })
    await page.goto(address(team))

    await expect(rows(page)).toHaveCount(4)
    await expect.poll(() => horizontalOverflow(page)).toBeLessThanOrEqual(0)
    for (const name of [/^Connected/, /^Disconnected/]) {
      await expect.poll(async () => (await views(page).getByRole('button', { name }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
  })
})
