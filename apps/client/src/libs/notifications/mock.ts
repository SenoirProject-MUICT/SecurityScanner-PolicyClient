import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import { ApiError } from '@/libs/api/client'
import { getMockWorkspaceAccess } from '@/libs/workspaces/mock'
import type { AppNotification, NotificationPreferences, NotificationRepository, PreferencesInput, RuleInput, RuleRole, WorkspaceRule } from './types'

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
    make(1, 4 * MINUTE, { category: 'workspace', type: 'workspace.scan_blocked', title: 'A scan blocked pull request #142 in acme/payments-api', body: 'The scan check failed on GitHub. A new commit starts a new scan.', link: '/repositories', workspace: acme }),
    make(2, HOUR, { category: 'workspace', type: 'workspace.github_sync_failed', title: 'GitHub sync failed for acme/web', body: 'The GitHub App can no longer read this repository. Reconnect it in Repositories.', link: '/repositories', workspace: acme }),
    make(3, 2 * HOUR, { category: 'workspace', type: 'workspace.invitation_received', title: 'Pim invited you to Northwind Platform as Reviewer', link: '/' }),
    make(4, 26 * HOUR, { category: 'app', type: 'app.update_available', title: 'Zentra 2.4.0 is available', body: 'Start the update from Settings > Administration > App update.', link: '/?settings=admin-update' }),
    make(5, 27 * HOUR, { category: 'workspace', type: 'workspace.member_joined', title: 'Nok joined the workspace', link: '/workspace-management?section=members', workspace: acme, readAt: new Date(now - 20 * HOUR).toISOString() }),
    make(6, 4 * DAY, { category: 'account', type: 'account.password_changed', title: 'Your password was changed', body: "If this wasn't you, reset your password now.", link: '/settings', readAt: new Date(now - 4 * DAY).toISOString() }),
    make(7, 9 * DAY, { category: 'app', type: 'app.release_published', title: "What's new in Zentra 2.3", link: '/?settings=whats-new', readAt: new Date(now - 8 * DAY).toISOString() }),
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

export const MOCK_PREFERENCES_KEY = 'policy-desk.mock-notification-preferences.v1'
export const MOCK_RULES_KEY = 'policy-desk.mock-notification-rules.v1'

const EVERYONE: RuleRole[] = ['owner', 'security_admin', 'reviewer']
const ADMINS: RuleRole[] = ['owner', 'security_admin']
const OWNER: RuleRole[] = ['owner']
/** Mirrors the server's catalogue for the configurable events (allowed and default roles). */
const CATALOGUE: Array<Pick<WorkspaceRule, 'type' | 'allowedRoles' | 'defaultRoles'>> = [
  { type: 'workspace.member_joined', allowedRoles: EVERYONE, defaultRoles: OWNER },
  { type: 'workspace.member_left', allowedRoles: EVERYONE, defaultRoles: OWNER },
  { type: 'workspace.invitation_answered', allowedRoles: OWNER, defaultRoles: OWNER },
  { type: 'workspace.member_role_changed', allowedRoles: EVERYONE, defaultRoles: OWNER },
  { type: 'workspace.github_sync_failed', allowedRoles: EVERYONE, defaultRoles: ADMINS },
  { type: 'workspace.github_connection_lost', allowedRoles: OWNER, defaultRoles: OWNER },
  { type: 'workspace.scan_blocked', allowedRoles: EVERYONE, defaultRoles: ADMINS },
  { type: 'workspace.policy_changed', allowedRoles: EVERYONE, defaultRoles: [] },
  { type: 'workspace.policy_ending_soon', allowedRoles: ADMINS, defaultRoles: ADMINS },
  { type: 'workspace.policy_waiting_approval', allowedRoles: ADMINS, defaultRoles: ADMINS },
]

/** A test can hold a named request back, fail it or forbid it in this tab only (sessionStorage `mock-<flag>:<name>`). */
function flag(kind: 'forbidden' | 'empty', name: string) {
  try { return Boolean(window.sessionStorage.getItem(`mock-${kind}:${name}`)) } catch { return false }
}
function readJson<T>(key: string, fallback: T): T {
  try { return (JSON.parse(window.localStorage.getItem(key) ?? 'null') as T | null) ?? fallback } catch { return fallback }
}
function currentUserId() { return readJson<{ id?: string }>('policy-desk.mock-auth.v1', {}).id ?? 'mock-user' }
const asPreferences = (value: PreferencesInput): NotificationPreferences => ({ ...value, account: true, lockedCategories: ['account'] })

function resolveRules(workspaceId: string): WorkspaceRule[] {
  const saved = readJson<Record<string, Record<string, { enabled: boolean; roles: RuleRole[] }>>>(MOCK_RULES_KEY, {})[workspaceId] ?? {}
  return CATALOGUE.map((entry) => {
    const override = saved[entry.type]
    return { ...entry, enabled: override?.enabled ?? entry.defaultRoles.length > 0, roles: override?.roles ?? [...entry.defaultRoles] }
  })
}

export const mockNotificationRepository: NotificationRepository = {
  async getPreferences() {
    await simulateMockLoading('notification-preferences')
    failMockRequest('notification-preferences')
    // A first-time user has both switches on.
    return asPreferences(readJson<Record<string, PreferencesInput>>(MOCK_PREFERENCES_KEY, {})[currentUserId()] ?? { app: true, workspace: true })
  },
  async putPreferences(input) {
    await simulateMockLoading('notification-preferences-save')
    failMockRequest('notification-preferences-save')
    const value = { app: input.app, workspace: input.workspace }
    window.localStorage.setItem(MOCK_PREFERENCES_KEY, JSON.stringify({ ...readJson(MOCK_PREFERENCES_KEY, {}), [currentUserId()]: value }))
    return asPreferences(value)
  },
  async getRules(workspaceId) {
    await simulateMockLoading('notification-rules')
    failMockRequest('notification-rules')
    const { role } = getMockWorkspaceAccess(workspaceId)
    if (!role || flag('forbidden', 'notification-rules')) throw new ApiError('You don’t have access to this workspace.', 403)
    return { canManage: role === 'owner', rules: flag('empty', 'notification-rules') ? [] : resolveRules(workspaceId) }
  },
  async putRules(workspaceId, rules: RuleInput[]) {
    await simulateMockLoading('notification-rules-save')
    failMockRequest('notification-rules-save')
    if (getMockWorkspaceAccess(workspaceId).role !== 'owner') throw new ApiError('Only the Owner can change notification rules.', 403)
    const catalogue = new Map(CATALOGUE.map((entry) => [entry.type, entry]))
    for (const rule of rules) {
      const entry = catalogue.get(rule.type)
      if (!entry) throw new ApiError(`Unknown event: ${rule.type}.`, 422)
      if (rule.roles.some((role) => !entry.allowedRoles.includes(role))) throw new ApiError(`Roles: not allowed for ${rule.type}.`, 422)
    }
    const all = readJson<Record<string, Record<string, { enabled: boolean; roles: RuleRole[] }>>>(MOCK_RULES_KEY, {})
    const next = { ...(all[workspaceId] ?? {}) }
    for (const rule of rules) next[rule.type] = { enabled: rule.enabled, roles: rule.roles }
    window.localStorage.setItem(MOCK_RULES_KEY, JSON.stringify({ ...all, [workspaceId]: next }))
    return { canManage: true, rules: resolveRules(workspaceId) }
  },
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
