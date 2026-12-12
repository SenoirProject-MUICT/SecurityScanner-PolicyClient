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
