/**
 * Whether a workspace had no policies and no history last time it loaded in this browser. It only
 * picks the loading state: what is really there always comes from the server.
 */
const key = (userId: string, workspaceId: string) => `policydesk-empty:v1:${userId}:${workspaceId}`

export function wasWorkspaceEmpty(userId: string, workspaceId: string) {
  try { return window.localStorage.getItem(key(userId, workspaceId)) !== null } catch { return false }
}

export function rememberWorkspaceEmpty(userId: string, workspaceId: string, isEmpty: boolean) {
  try {
    if (isEmpty) window.localStorage.setItem(key(userId, workspaceId), '1')
    else window.localStorage.removeItem(key(userId, workspaceId))
  } catch { /* Without storage the Overview just loads as a dashboard. */ }
}
