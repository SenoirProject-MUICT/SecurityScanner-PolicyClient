import type { Page } from '@playwright/test'
import { uniqueId } from './fixtures'
import { mockKeys } from './mock-team'

type Role = 'owner' | 'security_admin' | 'reviewer'
export type SeededWorkspace = { name: string; role: Role; isDefault?: boolean; members?: number; policies?: number; activityDaysAgo?: number | null; banner?: boolean }

const DAY = 86_400_000

/**
 * Seeds several workspaces for one mock account, each with the member, policy and activity
 * rows the picker counts. Returns their ids by name. The picker is shown at "/". Tests read the table, so the list layout is the default here; pass view: 'grid' for the cards.
 */
export async function seedMockWorkspaces(page: Page, workspaces: SeededWorkspace[], { view = 'list' }: { view?: 'grid' | 'list' } = {}) {
  await page.addInitScript((value) => localStorage.setItem('zentra-workspaces-view', value), view)
  const user = { id: 'mock-e2e-admin', name: 'Alex Admin', email: 'alex@example.com' }
  const now = Date.now()
  const ids: Record<string, string> = {}
  const rows = workspaces.map((workspace, index) => {
    const id = `mock-workspace-${uniqueId()}`
    ids[workspace.name] = id
    const age = workspace.activityDaysAgo === undefined ? 1 : workspace.activityDaysAgo
    // With no activity at all, everything is dated a year back and the server would say "last year"; null means none.
    const created = new Date(now - (age === null ? 400 : age) * DAY).toISOString()
    const others = Array.from({ length: Math.max(0, (workspace.members ?? 1) - 1) }, (_, other) => ({ id: `m-${id}-${other}`, workspaceId: id, userId: `other-${id}-${other}`, email: `p${other}@example.com`, name: `Person ${other}`, role: 'reviewer', status: 'active', isDefault: true, createdAt: created }))
    const own = { id: `m-${id}-me`, workspaceId: id, userId: user.id, email: user.email, name: user.name, role: workspace.role, status: 'active', isDefault: workspace.isDefault ?? index === 0, createdAt: created }
    const policies = Array.from({ length: workspace.policies ?? 0 }, (_, policy) => ({ id: `p-${id}-${policy}`, workspaceId: id, updatedAt: created }))
    return { id, workspace: { id, name: workspace.name, createdAt: created }, members: [own, ...others], policies }
  })
  await page.goto('/login')
  await page.evaluate(({ keys, user, rows }) => {
    localStorage.setItem(keys.auth, JSON.stringify(user))
    localStorage.setItem(keys.workspaces, JSON.stringify({ workspaces: rows.map((row) => row.workspace), members: rows.flatMap((row) => row.members), joinCodes: [] }))
    localStorage.setItem(keys.policies, JSON.stringify(rows.flatMap((row) => row.policies)))
  }, { keys: mockKeys, user, rows })
  return ids
}

export const workspaceTable = (page: Page) => page.getByRole('table', { name: 'Your workspaces' })
export const workspaceRow = (page: Page, name: string) => workspaceTable(page).getByRole('row').filter({ hasText: name })

/** Same hash as the mock client, so a seeded code is found when someone types it. */
function mockHash(value: string) { let result = 2166136261; for (const character of value) result = Math.imul(result ^ character.charCodeAt(0), 16777619); return (result >>> 0).toString(36) }

/**
 * Adds a join code to the mock data. Give workspaceId to attach it to a workspace the account is already in,
 * or workspaceName to create another workspace (owned by someone else) the account can join. Negative days = already expired.
 * Returns the workspace id.
 */
export async function seedJoinCode(page: Page, { code, workspaceId, workspaceName = 'Platform guild', expiresInDays = 7, revoked = false }: { code: string; workspaceId?: string; workspaceName?: string; expiresInDays?: number; revoked?: boolean }) {
  const id = workspaceId ?? `mock-workspace-${uniqueId()}`
  const now = Date.now()
  const joinCode = { id: `mock-join-code-${uniqueId()}`, workspaceId: id, codeHash: mockHash(code.toUpperCase()), createdAt: new Date(now).toISOString(), expiresAt: new Date(now + expiresInDays * DAY).toISOString(), revokedAt: revoked ? new Date(now).toISOString() : null, codeAvailable: false }
  await page.evaluate(({ key, id, workspaceName, workspaceId, joinCode }) => {
    const data = JSON.parse(localStorage.getItem(key) ?? '{"workspaces":[],"members":[],"joinCodes":[]}')
    if (!workspaceId) {
      data.workspaces.push({ id, name: workspaceName, createdAt: joinCode.createdAt })
      data.members.push({ id: `m-${id}-owner`, workspaceId: id, userId: `owner-${id}`, email: 'owner@example.com', name: 'Olive Owner', role: 'owner', status: 'active', isDefault: true, createdAt: joinCode.createdAt })
    }
    data.joinCodes.push(joinCode)
    localStorage.setItem(key, JSON.stringify(data))
  }, { key: mockKeys.workspaces, id, workspaceName, workspaceId, joinCode })
  return id
}
