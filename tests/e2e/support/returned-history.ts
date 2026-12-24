import type { Page } from '@playwright/test'
import { HISTORY_KEY, type KeptScan } from './disconnected-history'

/** Where the mock client keeps its GitHub connections. */
const REPOSITORIES_KEY = 'policy-desk.repositories.v2'

/** What came back to one repository. `reviews: null` is what the server answers a reviewer. */
/** `unlinked`: it was unticked before the disconnect, so it comes back attached but not followed. */
type Returned = { scans: number; reviews?: number | null; onHold?: number; unlinked?: boolean }
type Gap = { startedAt: string; endedAt: string }

const gap: Gap = { startedAt: '2026-11-04T09:00:00Z', endedAt: '2026-12-23T09:00:00Z' }

/**
 * The connected account as the server shows it right after a reconnect: repositories read, their
 * pull requests still importing, each with what came back from before the gap.
 */
export async function reconnectWithHistory(page: Page, workspaceId: string, returned: Record<string, Returned>) {
  await page.evaluate(({ key, workspaceId, returned, gap }) => {
    const store = JSON.parse(localStorage.getItem(key)!)
    const connection = store[workspaceId].connection
    const now = new Date().toISOString()
    connection.connectedAt = now
    connection.lastSyncedAt = now
    for (const repository of connection.repositories.filter((item: { isLinked: boolean }) => item.isLinked)) {
      const kept = returned[repository.name] ?? { scans: 0, reviews: 0 }
      const reviews = kept.reviews === undefined ? 0 : kept.reviews
      if (kept.unlinked) {
        Object.assign(repository, { isLinked: false, syncStatus: 'idle', lastSyncedAt: null, lastGap: { ...gap, scanCount: kept.scans, reviewCount: reviews, openReviewCount: reviews === null ? null : kept.onHold ?? 0 } })
        continue
      }
      Object.assign(repository, {
        syncStatus: 'syncing', lastSyncedAt: null,
        lastGap: { ...gap, scanCount: kept.scans, reviewCount: reviews, openReviewCount: reviews === null ? null : kept.onHold ?? 0 },
      })
    }
    localStorage.setItem(key, JSON.stringify(store))
  }, { key: REPOSITORIES_KEY, workspaceId, returned, gap })
  await page.reload()
}

/** The first import ends; the page notices on its next poll. */
export async function finishImport(page: Page, workspaceId: string) {
  await page.evaluate(({ key, workspaceId }) => {
    const store = JSON.parse(localStorage.getItem(key)!)
    const now = new Date().toISOString()
    for (const repository of store[workspaceId].connection.repositories) {
      if (repository.syncStatus === 'syncing') Object.assign(repository, { syncStatus: 'succeeded', lastSyncedAt: now })
    }
    localStorage.setItem(key, JSON.stringify(store))
  }, { key: REPOSITORIES_KEY, workspaceId })
}

/** Gives a connected repository kept scans and, optionally, its last gap. Returns its ID. */
export async function seedReturnedScans(page: Page, workspaceId: string, name: string, scans: KeptScan[], lastGap?: Gap) {
  return page.evaluate(({ repositoriesKey, historyKey, workspaceId, name, scans, lastGap }) => {
    const store = JSON.parse(localStorage.getItem(repositoriesKey)!)
    const repository = store[workspaceId].connection.repositories.find((item: { name: string }) => item.name === name)
    if (lastGap) repository.lastGap = { ...lastGap, scanCount: scans.length, reviewCount: 0, openReviewCount: 0 }
    localStorage.setItem(repositoriesKey, JSON.stringify(store))
    const history = JSON.parse(localStorage.getItem(historyKey) ?? '{}')
    localStorage.setItem(historyKey, JSON.stringify({ ...history, [workspaceId]: { ...history[workspaceId], scans: scans.map((scan) => ({ ...scan, repository_id: repository.id })) } }))
    return repository.id as string
  }, { repositoriesKey: REPOSITORIES_KEY, historyKey: HISTORY_KEY, workspaceId, name, scans, lastGap })
}

/** A second account on the workspace, as one connected before the one-account rule, with one repository. */
export async function addOlderAccount(page: Page, workspaceId: string, repositoryName: string) {
  await page.evaluate(({ key, workspaceId, repositoryName }) => {
    const store = JSON.parse(localStorage.getItem(key)!)
    const first = store[workspaceId]
    const template = first.connection.repositories[0]
    const connection = { ...first.connection, id: 'older-connection', accountLogin: 'older-labs', connectedAt: '2026-01-05T09:00:00Z', lastSyncedAt: new Date().toISOString(),
      repositories: [{ ...template, id: 'older-repository', connectionId: 'older-connection', name: repositoryName, owner: 'older-labs', fullName: `older-labs/${repositoryName}`, isLinked: true }] }
    store[workspaceId] = { ...first, others: [{ connection, requests: [], syncCount: 0 }] }
    localStorage.setItem(key, JSON.stringify(store))
  }, { key: REPOSITORIES_KEY, workspaceId, repositoryName })
  await page.reload()
}
