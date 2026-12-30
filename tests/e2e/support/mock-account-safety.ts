import type { Page } from '@playwright/test'
import { uniqueId } from './fixtures'

export const DAY_MS = 86_400_000
const AUTH_KEY = 'policy-desk.mock-auth.v1'
const WORKSPACE_KEY = 'policy-desk.mock-workspaces.v1'
const KEY_STORE = 'policy-desk.integration-metadata.v1'

export type SeedWorkspace = {
  name: string
  /** Default true. False makes the signed-in person a reviewer and someone else the owner. */
  owned?: boolean
  state?: 'active' | 'deleted' | 'purging'
  /** Applies to deleted workspaces. Negative daysLeft means the restore window has ended. */
  deletedDaysAgo?: number
  daysLeft?: number
  revision?: number
  hasIntegrations?: boolean
}

type SeedOptions = {
  workspaces?: SeedWorkspace[]
  /** Active API keys created by the signed-in person, for the impact summary. */
  keys?: number
  platformOwner?: boolean
  /** Navigate here after seeding (a path on this app, e.g. "/?settings=account"). */
  path?: string
}

/** Seeds the mock account's workspaces, deleted-workspace deadlines and owned keys. */
export async function seedMockAccountSafety(page: Page, options: SeedOptions = {}) {
  const user = { id: 'mock-e2e-admin', name: 'Alex Admin', email: 'alex@example.com' }
  const now = Date.now()
  const ids: Record<string, string> = {}
  const rows = (options.workspaces ?? []).map((workspace, index) => {
    const id = `mock-workspace-${uniqueId()}`
    ids[workspace.name] = id
    const owned = workspace.owned ?? true
    const created = new Date(now - 10 * DAY_MS).toISOString()
    const members = [
      { id: `m-${id}-me`, workspaceId: id, userId: user.id, email: user.email, name: user.name, role: owned ? 'owner' : 'reviewer', status: 'active', isDefault: owned && index === 0, createdAt: created },
      ...(owned ? [] : [{ id: `m-${id}-owner`, workspaceId: id, userId: `owner-${id}`, email: 'mai@example.com', name: 'Mai Tanaka', role: 'owner', status: 'active', isDefault: true, createdAt: created }]),
    ]
    const state = workspace.state ?? 'active'
    const record: Record<string, unknown> = { id, name: workspace.name, createdAt: created }
    if (state !== 'active') {
      const daysLeft = workspace.daysLeft ?? 30
      const deletedDaysAgo = workspace.deletedDaysAgo ?? 1
      record.lifecycleState = state
      record.deletedAt = new Date(now - deletedDaysAgo * DAY_MS).toISOString()
      record.purgeAfter = new Date(now + daysLeft * DAY_MS).toISOString()
      record.lifecycleRevision = workspace.revision ?? 2
    }
    if (workspace.hasIntegrations) record.hasIntegrations = true
    return { record, members }
  })
  const apiKeys = Array.from({ length: options.keys ?? 0 }, (_, index) => ({
    id: `key-${index}-${uniqueId()}`,
    workspaceId: String(rows[0]?.record.id ?? `mock-workspace-${uniqueId()}`),
    name: `CI key ${index + 1}`,
    prefix: `zk_${index}`,
    scopes: ['policies:read'],
    createdBy: user.id,
    createdAt: new Date(now - DAY_MS).toISOString(),
    lastUsedAt: null,
    expiresAt: new Date(now + 30 * DAY_MS).toISOString(),
    revokedAt: null,
  }))

  await page.goto('/login')
  await page.evaluate(({ authKey, workspaceKey, keyStore, user, rows, apiKeys, platformOwner }) => {
    localStorage.setItem(authKey, JSON.stringify(user))
    localStorage.setItem(workspaceKey, JSON.stringify({
      workspaces: rows.map((row) => row.record),
      members: rows.flatMap((row) => row.members),
      joinCodes: [],
      emailInvites: [],
    }))
    localStorage.setItem(keyStore, JSON.stringify(apiKeys))
    if (platformOwner) localStorage.setItem('zentra.mock.setup.owner', user.id)
  }, { authKey: AUTH_KEY, workspaceKey: WORKSPACE_KEY, keyStore: KEY_STORE, user, rows, apiKeys, platformOwner: options.platformOwner ?? false })
  if (options.path) await page.goto(options.path)
  return { ids, user }
}
