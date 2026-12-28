import type { AppNotification } from './types'

export const badgeLabel = (count: number) => (count > 9 ? '9+' : String(count))
export const bellName = (count: number) => (count > 0 ? `Notifications, ${count} unread` : 'Notifications')

/** The quiet line under a notification: where it came from. */
export function sourceLabel(item: AppNotification): string {
  if (item.type === 'workspace.invitation_received') return 'Invitation'
  if (item.workspace) return item.workspace.name
  if (item.category === 'app') return 'Zentra'
  if (item.category === 'account') return 'Account'
  return 'Workspace'
}

const WORKSPACE_PREFIX = /^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\/|$|\?)/i

/** Only app-relative paths are ever navigated to; anything else is dropped. */
export function safeLink(link: string | null): string | null {
  if (!link || !link.startsWith('/') || link.startsWith('//') || link.includes('\\')) return null
  return link
}

/** A path for the router, including the original destinations stored on older notifications. */
export function resolveLink(item: AppNotification, workspaceId: string, withWorkspace: (path: string, id: string) => string): string | null {
  if (item.type === 'workspace.announcement' || item.type === 'app.announcement') {
    const id = item.data?.announcement_id
    const target = item.workspace?.id ?? workspaceId
    return target && typeof id === 'string' && /^[a-z0-9-]{1,64}$/i.test(id)
      ? withWorkspace(`/?announcement=${id}`, target)
      : null
  }
  let safe = safeLink(item.link)
  if (!safe) return null
  if (safe === '/app-settings' || safe === '/app-settings?section=about') {
    if (item.type === 'app.update_available') safe = '/?settings=admin-update'
    else if (item.type === 'app.release_published') safe = '/?settings=whats-new'
    else if (item.type === 'account.platform_owner_granted') safe = '/?settings=admin-owner'
  }
  // A review assignment is stored with a link to the workspace; the review itself is named in data.
  if (item.type === 'workspace.scan_review_assigned') {
    const reviewId = item.data?.review_id
    if (typeof reviewId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(reviewId)) return withWorkspace(`/security-reviews/${reviewId}`, item.workspace?.id ?? workspaceId)
  }
  if (safe === '/') return safe // the workspace picker
  if (item.workspace?.id && (safe === `/${item.workspace.id}` || safe.startsWith(`/${item.workspace.id}/`) || safe.startsWith(`/${item.workspace.id}?`))) {
    return safe
  }
  return WORKSPACE_PREFIX.test(safe) ? safe : withWorkspace(safe, workspaceId)
}

export const filterLabel = {
  workspace: 'Workspaces',
  app: 'Zentra',
  account: 'Account & security',
} as const
