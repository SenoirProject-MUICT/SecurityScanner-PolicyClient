import type { Page } from '@playwright/test'
import { expect, uniqueId } from './fixtures'

/**
 * Signs in a fresh admin of a fresh workspace in the mock client, which keeps everything in
 * localStorage. Seeds once per tab, so signing out or reloading behaves as it would for a user.
 */
export async function openMockWorkspace(page: Page, { path = '', theme }: { path?: string; theme?: 'light' | 'dark' } = {}) {
  const workspaceId = `mock-workspace-${uniqueId()}`
  const user = { id: 'mock-e2e-admin', name: 'Alex Admin', email: 'alex@example.com' }
  const now = new Date().toISOString()
  const workspaces = {
    workspaces: [{ id: workspaceId, name: 'E2E workspace', createdAt: now }],
    members: [{ id: 'membership-admin', workspaceId, userId: user.id, email: user.email, name: user.name, role: 'admin', status: 'active', isDefault: true, createdAt: now }],
    joinCodes: [],
  }
  await page.addInitScript((seed) => {
    if (sessionStorage.getItem('e2e-seeded')) return
    localStorage.setItem('policy-desk.mock-auth.v1', JSON.stringify(seed.user))
    localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(seed.workspaces))
    if (seed.theme) localStorage.setItem('zentra-theme', seed.theme)
    sessionStorage.setItem('e2e-seeded', '1')
  }, { user, workspaces, theme })
  // A cold dev server compiles the app on the first visit, which can take a while on a busy machine.
  await page.goto(`/${workspaceId}${path}`)
  await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible({ timeout: 60_000 })
  return { workspaceId, user }
}
