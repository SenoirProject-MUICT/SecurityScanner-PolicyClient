import { AxeBuilder } from '@axe-core/playwright'
import { horizontalOverflow } from '../support/app'
import { seedDisconnected } from '../support/disconnected'
import { connectMockAccount, keptScan, sampleScans, scanList } from '../support/disconnected-history'
import { expect, test } from '../support/fixtures'
import { addOlderAccount, finishImport, reconnectWithHistory, seedReturnedScans } from '../support/returned-history'
import type { Page } from '@playwright/test'

test.skip(({ mode }) => mode !== 'mock', 'The mock stands in for the server’s reconnect and first import.')

const back = (page: Page) => page.getByRole('status').filter({ hasText: 'Your history is back' })
const rows = (page: Page) => page.getByRole('region', { name: 'Repositories' })
const repositoriesTab = async (page: Page) => page.getByRole('tab', { name: /^Repositories/ }).click()

const everything = {
  'payments-api': { scans: 38, reviews: 12, onHold: 2 },
  'policydesk-web': { scans: 21, reviews: 8, onHold: 1 },
  'infra-config': { scans: 9, reviews: 1, onHold: 0 },
}

test('after reconnecting, the import notice says what came back and each repository has its count @smoke @regression', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  await reconnectWithHistory(page, team.workspaceId, everything)

  await expect(back(page)).toContainText('Your history is back: 68 scans and 21 reviews in 3 repositories. 3 reviews on hold can be decided again. Open them')
  await expect(back(page)).toContainText('Importing pull requests')
  await expect(back(page).getByRole('link', { name: 'Open them' })).toHaveAttribute('href', `/${team.workspaceId}/security-reviews?tab=open`)
  await repositoriesTab(page)
  await expect(rows(page).getByRole('link', { name: /^payments-api/ })).toContainText('38 earlier scans are back')
  await expect(rows(page).getByRole('link', { name: /^payments-api.*38 earlier scans are back/ })).toBeVisible()
  await expect(rows(page).getByRole('link', { name: /^infra-config/ })).toContainText('9 earlier scans are back')

  // The sentence and the counts go when the first import finishes.
  await finishImport(page, team.workspaceId)
  await expect(back(page)).toHaveCount(0)
  await expect(rows(page)).not.toContainText('earlier scan')
})

test('when one repository did not come back, the notice says how many did and where the other is @regression', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  await seedDisconnected(page, team.workspaceId, [{ name: 'mobile-app', scans: 4 }, { name: 'never-scanned' }, { name: 'elsewhere', account: 'northwind', scans: 2 }])
  await reconnectWithHistory(page, team.workspaceId, { 'payments-api': { scans: 1, reviews: 1, onHold: 1 }, 'infra-config': { scans: 0 } })

  await expect(back(page)).toContainText('Your history is back for 1 of 2 repositories. The GitHub App can’t see the other one, so it stays disconnected. View it or give access on GitHub.')
  await expect(back(page).getByRole('link', { name: 'give access on GitHub' })).toHaveAttribute('href', /github\.com/)
  await repositoriesTab(page)
  await expect(rows(page).getByRole('link', { name: /^payments-api/ })).toContainText('1 earlier scan is back')
  await expect(rows(page).getByRole('link', { name: /^infra-config/ })).toContainText('No earlier scans')
  await back(page).getByRole('link', { name: 'View it' }).click()
  await expect(page).toHaveURL(/show=disconnected/)
})

test('with nothing to bring back, the import notice stays as it was @regression', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  await reconnectWithHistory(page, team.workspaceId, { 'payments-api': { scans: 0 } })

  await expect(page.getByRole('status').filter({ hasText: 'Importing pull requests from 3 repositories.' })).toBeVisible()
  await expect(back(page)).toHaveCount(0)
  await repositoriesTab(page)
  await expect(rows(page)).not.toContainText('earlier scan')
})

test('a reviewer is told about scans only @regression', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  await team.as('reviewer')
  await page.goto(`/${team.workspaceId}/repositories`)
  await reconnectWithHistory(page, team.workspaceId, { 'payments-api': { scans: 38, reviews: null }, 'infra-config': { scans: 1, reviews: null } })

  await expect(back(page)).toContainText('Your history is back: 39 scans in 2 repositories.')
  await expect(back(page)).not.toContainText('review')
  await expect(back(page).getByRole('link')).toHaveCount(0)
})

test('a repository that comes back unticked is not counted @regression', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  await reconnectWithHistory(page, team.workspaceId, { 'payments-api': { scans: 2 }, 'infra-config': { scans: 30, reviews: 4, onHold: 4, unlinked: true } })

  await expect(back(page)).toContainText('Your history is back: 2 scans in 1 repository.')
  await expect(back(page)).not.toContainText(/review|can’t see/)
})

test('another account’s rows say nothing about what came back @regression', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  await reconnectWithHistory(page, team.workspaceId, { 'payments-api': { scans: 2 } })
  await addOlderAccount(page, team.workspaceId, 'legacy-tools')
  await repositoriesTab(page)

  await expect(rows(page).getByRole('link', { name: /^payments-api/ })).toContainText('2 earlier scans are back')
  await expect(rows(page).getByRole('link', { name: /^legacy-tools/ })).not.toContainText('earlier scan')
})

test('when the scan totals cannot be read, the History tab stays and offers to try again @regression', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  const repositoryId = await seedReturnedScans(page, team.workspaceId, 'payments-api', sampleScans())
  await page.evaluate(() => sessionStorage.setItem('e2e-history-fail', '1'))
  await page.goto(`/${team.workspaceId}/repositories/${repositoryId}?tab=history`)

  await expect(page.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t load this history' })).toBeVisible()
  await page.evaluate(() => sessionStorage.removeItem('e2e-history-fail'))
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(scanList(page).getByRole('listitem')).toHaveCount(4)
})

test('a connected repository with scans has a History tab, with the time it was not connected @smoke @regression', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  const repositoryId = await seedReturnedScans(page, team.workspaceId, 'payments-api', sampleScans(), { startedAt: '2026-10-28T09:00:00Z', endedAt: '2026-11-03T12:00:00Z' })
  await page.goto(`/${team.workspaceId}/repositories/${repositoryId}`)

  await page.getByRole('tab', { name: 'History' }).click()
  await expect(page).toHaveURL(/tab=history/)
  await expect(scanList(page).getByRole('listitem')).toHaveText([
    /#143/, /#128/, /#126/, 'This repository wasn’t connected from Oct 28 to Nov 3, 2026. Scans from that time may be missing.', /#121/,
  ])
  // A waiting review is open again, not on hold.
  await expect(page.getByRole('button', { name: /^Open/ })).toBeVisible()
  await expect(scanList(page).getByRole('listitem').first()).toContainText('Needs review')

  await scanList(page).getByRole('link', { name: /#126/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: /Pull request #126/ })).toBeVisible()
  await expect(page.getByRole('main')).not.toContainText('read-only')
  await page.getByRole('main').getByRole('link', { name: 'payments-api' }).click()
  await expect(page.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true')
})

test('a connected repository with no scans has no History tab @regression', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  const repositoryId = await seedReturnedScans(page, team.workspaceId, 'payments-api', [])
  await page.goto(`/${team.workspaceId}/repositories/${repositoryId}?tab=history`)

  await expect(page.getByRole('tab', { name: 'Pull requests' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tab', { name: 'History' })).toHaveCount(0)
})

test('the History tab passes an accessibility scan @a11y', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  const repositoryId = await seedReturnedScans(page, team.workspaceId, 'payments-api', sampleScans(), { startedAt: '2026-10-28T09:00:00Z', endedAt: '2026-11-03T12:00:00Z' })
  await page.goto(`/${team.workspaceId}/repositories/${repositoryId}?tab=history`)

  await expect(scanList(page).getByRole('listitem')).toHaveCount(5)
  expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([])
})

test('the reconnect notice and the History tab fit a phone @mobile', async ({ team }) => {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  await reconnectWithHistory(page, team.workspaceId, everything)
  await expect(back(page)).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

  const repositoryId = await seedReturnedScans(page, team.workspaceId, 'payments-api', [keptScan(7, '2026-10-01', { reasons: ['x'.repeat(120)] })])
  await page.goto(`/${team.workspaceId}/repositories/${repositoryId}?tab=history`)
  // The reconnect above left its gap on this repository, so the line is there on a phone too.
  await expect(scanList(page).getByRole('listitem')).toHaveText([/wasn’t connected from/, /#7/])
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  expect((await page.getByRole('tab', { name: 'History' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
})
