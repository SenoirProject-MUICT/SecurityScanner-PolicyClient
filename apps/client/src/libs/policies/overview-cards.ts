/**
 * What the Overview showed on the last visit, per account and workspace. It only decides whether
 * the page holds a card's place while the data loads; what is really shown always comes from the
 * server. The values live in this browser, like the empty-workspace hint in ./empty-workspace.ts.
 */
const setupCardKey = (userId: string, workspaceId: string) => `policydesk-setup-card:v1:${userId}:${workspaceId}`
const approvalBannerKey = (userId: string, workspaceId: string) => `policydesk-approval-banner:v1:${userId}:${workspaceId}`

function readShown(key: string) {
  try { return window.localStorage.getItem(key) === '1' } catch { return false }
}

function writeShown(key: string, shown: boolean) {
  try {
    if (shown) window.localStorage.setItem(key, '1')
    else window.localStorage.removeItem(key)
  } catch { /* Without storage the page simply loads without reserving space. */ }
}

export function wasSetupCardShown(userId: string | undefined, workspaceId: string) {
  return Boolean(userId) && readShown(setupCardKey(userId!, workspaceId))
}

export function rememberSetupCardShown(userId: string | undefined, workspaceId: string, shown: boolean) {
  if (userId) writeShown(setupCardKey(userId, workspaceId), shown)
}

/** The banner's count as well as its presence: the text wraps differently for different counts. */
export function readApprovalBanner(userId: string | undefined, workspaceId: string) {
  if (!userId) return 0
  try { return Number(window.localStorage.getItem(approvalBannerKey(userId, workspaceId))) || 0 } catch { return 0 }
}

export function rememberApprovalBanner(userId: string | undefined, workspaceId: string, pendingCount: number) {
  if (!userId) return
  try {
    if (pendingCount > 0) window.localStorage.setItem(approvalBannerKey(userId, workspaceId), String(pendingCount))
    else window.localStorage.removeItem(approvalBannerKey(userId, workspaceId))
  } catch { /* Without storage the page simply loads without reserving space. */ }
}

/** How many rows each Overview section showed last visit, so loading skeletons keep their height. */
export type OverviewSectionCounts = { attention?: number; status?: number; coming?: number; recent?: number }
const sectionCountsKey = (userId: string, workspaceId: string) => `policydesk-overview-counts:v1:${userId}:${workspaceId}`

export function readOverviewSectionCounts(userId: string | undefined, workspaceId: string | undefined): OverviewSectionCounts {
  if (!userId || !workspaceId) return {}
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(sectionCountsKey(userId, workspaceId)) ?? '{}')
    if (!value || typeof value !== 'object') return {}
    const record = value as Record<string, unknown>
    const counts: OverviewSectionCounts = {}
    for (const key of ['attention', 'status', 'coming', 'recent'] as const) {
      if (typeof record[key] === 'number' && Number.isFinite(record[key])) counts[key] = Math.max(0, Math.min(12, Math.floor(record[key] as number)))
    }
    return counts
  } catch { return {} }
}

export function rememberOverviewSectionCounts(userId: string | undefined, workspaceId: string | undefined, counts: OverviewSectionCounts) {
  if (!userId || !workspaceId) return
  try { window.localStorage.setItem(sectionCountsKey(userId, workspaceId), JSON.stringify(counts)) } catch { /* Without storage the skeletons use three rows. */ }
}
