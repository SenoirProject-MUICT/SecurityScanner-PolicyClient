import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import type { AppNotification, NotificationRepository } from './types'

/** Mock mode keeps one person's notifications in localStorage (a test can write it directly). */
export const MOCK_NOTIFICATIONS_KEY = 'policy-desk.mock-notifications.v1'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function demoData(): AppNotification[] {
  const now = Date.now()
  const make = (n: number, ago: number, values: Partial<AppNotification> & Pick<AppNotification, 'title' | 'category' | 'type'>): AppNotification => ({
    id: `demo-${n}`, body: null, link: null, workspace: null, createdAt: new Date(now - ago).toISOString(), readAt: null, ...values,
  })
  const acme = { id: 'demo-workspace', name: 'Acme Security' }
  return [
    make(1, 4 * MINUTE, { category: 'workspace', type: 'workspace.pr_needs_attention', title: 'Pull request #142 in acme/payments-api needs review', body: 'Scanner verdict: 2 policy matches need a decision.', link: '/repositories', workspace: acme }),
    make(2, HOUR, { category: 'workspace', type: 'workspace.github_sync_failed', title: 'GitHub sync failed for acme/web', body: 'The GitHub App can no longer read this repository. Reconnect it in Repositories.', link: '/repositories', workspace: acme }),
    make(3, 2 * HOUR, { category: 'workspace', type: 'workspace.invitation_received', title: 'Pim invited you to Northwind Platform as Reviewer', link: '/' }),
    make(4, 26 * HOUR, { category: 'app', type: 'app.update_available', title: 'Zentra 2.4.0 is available', body: 'Start the update from App settings > About.', link: '/app-settings' }),
    make(5, 27 * HOUR, { category: 'workspace', type: 'workspace.member_joined', title: 'Nok joined the workspace', link: '/workspace-management?section=members', workspace: acme, readAt: new Date(now - 20 * HOUR).toISOString() }),
    make(6, 4 * DAY, { category: 'account', type: 'account.password_changed', title: 'Your password was changed', body: "If this wasn't you, reset your password now.", link: '/settings', readAt: new Date(now - 4 * DAY).toISOString() }),
    make(7, 9 * DAY, { category: 'app', type: 'app.release_published', title: "What's new in Zentra 2.3", link: '/app-settings', readAt: new Date(now - 8 * DAY).toISOString() }),
    make(8, 12 * DAY, { category: 'workspace', type: 'workspace.member_role_changed', title: 'Mali made Arun a Reviewer', link: '/workspace-management?section=members', workspace: acme, readAt: new Date(now - 11 * DAY).toISOString() }),
  ]
}

function read(): AppNotification[] {
  try {
    const raw = window.localStorage.getItem(MOCK_NOTIFICATIONS_KEY)
    if (raw) return JSON.parse(raw) as AppNotification[]
  } catch { /* fall through to the default */ }
  // Under automation a test chooses what exists; a person trying mock mode sees sample items.
  return navigator.webdriver ? [] : demoData()
}

function save(items: AppNotification[]) { window.localStorage.setItem(MOCK_NOTIFICATIONS_KEY, JSON.stringify(items)) }
const newestFirst = (items: AppNotification[]) => [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))

export const mockNotificationRepository: NotificationRepository = {
  async list(filters, limit, cursor) {
    await simulateMockLoading('notifications')
    failMockRequest('notifications')
    const matching = newestFirst(read()).filter((item) => (!filters.unread || !item.readAt) && (!filters.category || item.category === filters.category) && (!filters.workspaceId || item.workspace?.id === filters.workspaceId))
    const start = cursor ? Number(cursor) || 0 : 0
    const items = matching.slice(start, start + limit)
    return { items, nextCursor: start + limit < matching.length ? String(start + limit) : null }
  },
  async count() {
    failMockRequest('notifications-count')
    const items = newestFirst(read())
    return { count: items.filter((item) => !item.readAt).length, newestAt: items[0]?.createdAt ?? null }
  },
  async markOne(id, readState) { await this.markMany([id], readState) },
  async markMany(ids, readState) {
    const now = new Date().toISOString()
    save(read().map((item) => ids.includes(item.id) ? { ...item, readAt: readState ? item.readAt ?? now : null } : item))
  },
  async markAll({ upTo, category, workspaceId }) {
    const now = new Date().toISOString()
    let updated = 0
    save(read().map((item) => {
      if (item.readAt || item.createdAt > upTo || (category && item.category !== category) || (workspaceId && item.workspace?.id !== workspaceId)) return item
      updated += 1
      return { ...item, readAt: now }
    }))
    return updated
  },
}
