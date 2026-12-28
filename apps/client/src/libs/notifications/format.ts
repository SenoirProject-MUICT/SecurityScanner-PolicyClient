import type { AppNotification } from './types'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

export function dayGroup(value: string, now = new Date()): 'Today' | 'Yesterday' | 'Earlier' {
  const days = Math.round((startOfDay(now) - startOfDay(new Date(value))) / 86_400_000)
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : 'Earlier'
}

/** "Just now", "4 min ago", "1 h ago", "Yesterday", "Mon" within a week, then "Dec 9" (with the year when it is not this one). */
export function relativeTime(value: string, now = new Date()): string {
  const date = new Date(value)
  const age = now.getTime() - date.getTime()
  if (age < MINUTE) return 'Just now'
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`
  if (dayGroup(value, now) === 'Today') return `${Math.floor(age / HOUR)} h ago`
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  if (days === 1) return 'Yesterday'
  if (days < 7) return new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(date)
  return new Intl.DateTimeFormat(undefined, date.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
}

export const fullTime = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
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
