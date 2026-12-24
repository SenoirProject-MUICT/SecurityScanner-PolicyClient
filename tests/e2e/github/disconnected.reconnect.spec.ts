import type { Page } from '@playwright/test'
import { connectGithub } from '../support/code-review'
import { keptRepositories, seedDisconnected } from '../support/disconnected'
import { connectMockAccount, HISTORY_KEY, REPO, seedHistory } from '../support/disconnected-history'
import { expect, test, type Team } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'The mock stands in for the server’s background import.')

/**
 * After a reconnect the server saves the connection first and reattaches repositories in the
 * background, so only the connections read shows them arriving. A syncing repository keeps it polling.
 */
async function startImport(page: Page, workspaceId: string) {
  await page.evaluate((workspaceId) => {
    const store = JSON.parse(localStorage.getItem('policy-desk.repositories.v2')!)
    store[workspaceId].connection.repositories[0].syncStatus = 'syncing'
    localStorage.setItem('policy-desk.repositories.v2', JSON.stringify(store))
  }, workspaceId)
}

/** The background task finishes: nothing kept is disconnected any more. */
async function finishImport(page: Page, workspaceId: string) {
  await page.evaluate(([workspaceId, historyKey]) => {
    const edit = (key: string, change: (store: any) => void) => {
      const store = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (!store) return
      change(store)
      localStorage.setItem(key, JSON.stringify(store))
    }
    edit('policy-desk.repositories.v2', (store) => { store[workspaceId].connection.repositories[0].syncStatus = 'succeeded' })
    edit(historyKey, (store) => {
      const kept = store[workspaceId]
      // A scan page reads its repository from here, so it stays, no longer disconnected.
      if (kept.scans?.length) kept.repositories.forEach((repository: { disconnected_at: string | null }) => { repository.disconnected_at = null })
      else kept.repositories = []
    })
    edit('policy-desk.scan-reviews.v1', (store) => {
      for (const review of store.reviews[workspaceId] ?? []) review.repository_disconnected_at = null
    })
  }, [workspaceId, HISTORY_KEY] as const)
}

test('the Disconnected list empties when the reconnect’s import brings the repositories back @regression', async ({ team }) => {
  const page = await connectGithub(team)
  await seedDisconnected(page, team.workspaceId, keptRepositories)
  await startImport(page, team.workspaceId)
  await page.goto(`/${team.workspaceId}/repositories?view=repositories&show=disconnected`)
  const rows = page.getByRole('list', { name: 'Disconnected repositories' }).getByRole('listitem')
  await expect(rows).toHaveCount(4)

  await finishImport(page, team.workspaceId)

  await expect(page.getByRole('group', { name: 'Which repositories' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
})

async function openDuringImport(team: Team, path: string) {
  const page = await team.as('owner')
  await connectMockAccount(page, team)
  await seedHistory(page, team)
  await startImport(page, team.workspaceId)
  await page.goto(`/${team.workspaceId}${path}`)
  return page
}

for (const [screen, path, noun] of [
  ['kept scan', `/repositories/${REPO}/scans/kept-scan-121`, 'scan'],
  ['review', '/security-reviews/kept-review-risky', 'review'],
] as const) {
  test(`a ${screen} stops being read-only when the import finishes @regression`, async ({ team }) => {
    const page = await openDuringImport(team, path)
    const notice = page.getByRole('status').filter({ hasText: `this ${noun} is read-only` })
    await expect(notice).toBeVisible()

    await finishImport(page, team.workspaceId)

    await expect(notice).toHaveCount(0)
  })
}
