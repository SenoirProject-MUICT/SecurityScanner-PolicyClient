import type { Page } from '@playwright/test'
import { OUT_OF_DATE_AFTER_MS } from '../../../apps/client/src/libs/repositories/sync-health'
import { horizontalOverflow } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample GitHub account.')

type MockRepo = {
  id: string
  name: string
  isLinked: boolean
  lastSyncedAt: string | null
  openRequestCount: number
  visibility: 'public' | 'private' | 'internal'
  language: string | null
  description: string | null
  starsCount: number
  forksCount: number
  updatedAt: string | null
}

type Stored = {
  connection: {
    status: string
    syncError: string | null
    lastSyncedAt: string | null
    repositories: MockRepo[]
  }
  requests: Array<{ repositoryId: string; state: string }>
}

async function connect(team: Team) {
  const page = await team.as('admin')
  await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await expect(repositories(page)).toBeVisible()
  return page
}

const repositories = (page: Page) => page.getByRole('region', { name: 'Repositories' })
const rows = (page: Page) => repositories(page).getByRole('link')
const syncChip = (page: Page) => page.getByRole('main').getByRole('button', { name: /^(Synced|Syncing|Not synced|GitHub|\d+ repositor)/ })

test.describe('Repositories page redesign', () => {
  test('keeps the Repository heading and updates the Repositories tab count @smoke @regression', async ({ team }) => {
    const page = await connect(team)
    await expect(page.getByRole('heading', { level: 1, name: 'Repository' })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Repositories 3' })).toBeVisible()

    await page.evaluate(({ workspaceId }) => {
      const key = 'policy-desk.repositories.v2'
      const store = JSON.parse(localStorage.getItem(key)!) as Record<string, Stored>
      for (const repo of store[workspaceId].connection.repositories) {
        repo.isLinked = repo.name === 'payments-api'
      }
      localStorage.setItem(key, JSON.stringify(store))
    }, { workspaceId: team.workspaceId })
    await page.reload()

    await expect(page.getByRole('heading', { level: 1, name: 'Repository' })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Repositories 1' })).toBeVisible()
    await expect(rows(page)).toHaveCount(1)
  })

  test('shows one unified list with visibility, description, language, stars, forks, PRs, and attention @smoke @regression', async ({ team }) => {
    const page = await connect(team)
    const section = repositories(page)

    // No split groups.
    for (const heading of ['With open pull requests', 'Had open pull requests', 'Had none open', 'No open pull requests', 'Not synced yet']) {
      await expect(section.getByRole('heading', { name: heading })).toHaveCount(0)
    }

    const web = section.getByRole('link').filter({ hasText: 'policydesk-web' })
    await expect(web).toContainText('Private')
    await expect(web).toContainText('Security policy client web application')
    await expect(web).toContainText('TypeScript')
    await expect(web).toContainText('48')
    await expect(web).toContainText('9')
    await expect(web).toContainText('2 with failing checks')
    await expect(web).toContainText('2 open')

    const infra = section.getByRole('link').filter({ hasText: 'infra-config' })
    await expect(infra).toContainText('Public')
    await expect(infra).toContainText('HCL')
  })

  test('filters by visibility, language, open PRs, needs attention, and sorts cleanly @regression', async ({ team }) => {
    const page = await connect(team)
    // Link docs-site (0 open PRs) so Has open PRs has a repository to hide.
    await page.evaluate(({ workspaceId }) => {
      const key = 'policy-desk.repositories.v2'
      const store = JSON.parse(localStorage.getItem(key)!) as Record<string, Stored>
      const docs = store[workspaceId].connection.repositories.find((repo) => repo.name === 'docs-site')!
      docs.isLinked = true
      docs.lastSyncedAt = new Date().toISOString()
      localStorage.setItem(key, JSON.stringify(store))
    }, { workspaceId: team.workspaceId })
    await page.reload()
    await expect(rows(page)).toHaveCount(4)

    // Has open PRs filter.
    await page.getByRole('button', { name: 'Has open PRs' }).click()
    await expect(rows(page)).toHaveCount(3)
    await expect(repositories(page).getByRole('link').filter({ hasText: 'docs-site' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Has open PRs' }).click()
    await expect(rows(page)).toHaveCount(4)

    // Needs attention filter.
    await page.getByRole('button', { name: 'Needs attention' }).click()
    await expect(rows(page)).toHaveCount(2)
    await expect(rows(page)).toContainText(['payments-api', 'policydesk-web'])
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await expect(rows(page)).toHaveCount(4)

    // Visibility filter.
    await page.getByRole('combobox', { name: 'Visibility' }).click()
    await page.getByRole('option', { name: 'Public' }).click()
    await expect(rows(page)).toHaveCount(2)
    await expect(rows(page)).toContainText(['infra-config', 'docs-site'])

    // Language filter combined with visibility → empty state recovery.
    await page.getByRole('combobox', { name: 'Language' }).click()
    await page.getByRole('option', { name: 'Python' }).click()
    await expect(page.getByText('No repositories match the selected filters.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filters' }).last().click()
    await expect(rows(page)).toHaveCount(4)

    // Sort by Name.
    await page.getByRole('combobox', { name: 'Sort repositories' }).click()
    await page.getByRole('option', { name: 'Name' }).click()
    await expect(rows(page)).toContainText(['docs-site', 'infra-config', 'payments-api', 'policydesk-web'])

    // Sort by Stars.
    await page.getByRole('combobox', { name: 'Sort repositories' }).click()
    await page.getByRole('option', { name: 'Stars' }).click()
    await expect(rows(page)).toContainText(['policydesk-web', 'payments-api', 'infra-config', 'docs-site'])
  })

  test('shows an amber sync status chip with tooltip and quick sync button when stale @a11y @regression', async ({ team }) => {
    const page = await connect(team)
    await page.evaluate(({ workspaceId, age }) => {
      const key = 'policy-desk.repositories.v2'
      const store = JSON.parse(localStorage.getItem(key)!) as Record<string, Stored>
      const then = new Date(Date.now() - age).toISOString()
      store[workspaceId].connection.lastSyncedAt = then
      for (const repo of store[workspaceId].connection.repositories) {
        if (repo.lastSyncedAt) repo.lastSyncedAt = then
      }
      localStorage.setItem(key, JSON.stringify(store))
    }, { workspaceId: team.workspaceId, age: 2 * OUT_OF_DATE_AFTER_MS })
    await page.reload()

    // No large stale banner.
    await expect(page.getByRole('status', { name: 'Sync problem' })).toHaveCount(0)
    await expect(page.getByText(/No full sync for/)).toHaveCount(0)

    const chip = syncChip(page)
    await expect(chip).toHaveAttribute('data-stale', 'true')
    await expect(chip).toContainText('Synced 2 days ago')

    // Tooltip explains the stale state.
    await chip.hover()
    await expect(page.locator('.ui-tooltip')).toContainText('Pull requests opened or closed since then may be missing.')

    // Compact sync icon button triggers a sync and clears the amber state.
    await page.getByRole('main').getByRole('button', { name: 'Sync now' }).click()
    await expect(chip).not.toHaveAttribute('data-stale', 'true')
  })

  test('renders repository cards on a phone without sideways scrolling @mobile', async ({ team }) => {
    const page = await connect(team)
    const firstCard = rows(page).first()
    await expect(firstCard).toBeVisible()
    await expect(firstCard).toContainText('payments-api')
    await expect(firstCard).toContainText('Python')
    await expect(firstCard).toContainText('2 open')
    expect((await firstCard.boundingBox())!.height).toBeGreaterThanOrEqual(48)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })

  test('renders legacy stored mock repositories missing metadata fields @regression', async ({ team }) => {
    const page = await connect(team)
    await page.evaluate(({ workspaceId }) => {
      const key = 'policy-desk.repositories.v2'
      const store = JSON.parse(localStorage.getItem(key)!) as Record<string, { connection: { repositories: Array<Record<string, unknown>> } }>
      for (const repo of store[workspaceId].connection.repositories) {
        delete repo.description
        delete repo.language
        delete repo.starsCount
        delete repo.forksCount
        delete repo.visibility
        delete repo.updatedAt
      }
      localStorage.setItem(key, JSON.stringify(store))
    }, { workspaceId: team.workspaceId })
    await page.reload()

    await expect(repositories(page)).toBeVisible()
    await expect(rows(page)).toHaveCount(3)
    const web = repositories(page).getByRole('link').filter({ hasText: 'policydesk-web' })
    await expect(web).toContainText('Private')
    await expect(web).toContainText('TypeScript')
    await expect(web).toContainText('48')
  })
})
