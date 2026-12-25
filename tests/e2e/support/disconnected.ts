import type { Page } from '@playwright/test'

/** Sets how many open reviews the workspace's first mock account has, then reads the page again. */
export async function seedOpenReviews(page: Page, workspaceId: string, count: number) {
  await page.evaluate(({ workspaceId, count }) => {
    const store = JSON.parse(localStorage.getItem('policy-desk.repositories.v2')!)
    store[workspaceId].connection.openReviewCount = count
    localStorage.setItem('policy-desk.repositories.v2', JSON.stringify(store))
  }, { workspaceId, count })
  await page.reload()
}

export type KeptRepository = {
  name: string
  account?: string
  reason?: 'account_disconnected' | 'repository_removed'
  scans?: number
  reviews?: number
  onHold?: number
}

/** Puts disconnected repositories into the mock's storage; the caller loads the page afterwards. */
export async function seedDisconnected(page: Page, workspaceId: string, kept: KeptRepository[]) {
  await page.evaluate(({ workspaceId, kept }) => {
    const rows = kept.map((item, index) => ({
      id: `kept-${index}`,
      name: item.name,
      full_name: `${item.account ?? 'acme-labs'}/${item.name}`,
      account_login: item.account ?? 'acme-labs',
      disconnected_at: '2026-11-04T09:00:00Z',
      disconnected_reason: item.reason ?? 'account_disconnected',
      scan_count: item.scans ?? 0,
      review_count: item.reviews ?? 0,
      open_review_count: item.onHold ?? 0,
    }))
    const key = 'policy-desk.disconnected-history.v1'
    const store = JSON.parse(localStorage.getItem(key) ?? '{}')
    localStorage.setItem(key, JSON.stringify({ ...store, [workspaceId]: { ...store[workspaceId], repositories: rows } }))
  }, { workspaceId, kept })
}

export const keptRepositories: KeptRepository[] = [
  { name: 'payments-api', scans: 38, reviews: 12, onHold: 2 },
  { name: 'docs-site', scans: 1, reviews: 0 },
  { name: 'customer-identity-verification-and-consent-service', reason: 'repository_removed', scans: 9, reviews: 1 },
  { name: 'infra-config' },
]
