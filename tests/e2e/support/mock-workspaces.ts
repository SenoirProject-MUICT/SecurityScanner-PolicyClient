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
