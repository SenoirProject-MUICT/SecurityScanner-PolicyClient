import type { Page } from '@playwright/test'
import { expect, uniqueId } from './fixtures'

/**
 * Signs in a fresh admin of a fresh workspace in the mock client, which keeps everything in
 * localStorage. Seeds once per tab, so signing out or reloading behaves as it would for a user.
 */
export async function openMockWorkspace(page: Page, { path = '', theme, githubPrompt = false, githubApp, role = 'owner', ownsElsewhere = false, shell = true, workspaceName = 'E2E workspace' }: { path?: string; theme?: 'light' | 'dark'; githubPrompt?: boolean; githubApp?: 'unavailable' | 'none'; /** Anyone but the owner joins a workspace that Mai Tanaka owns. */ role?: 'owner' | 'security_admin' | 'reviewer'; /** A reviewer who also owns a second workspace of their own. */ ownsElsewhere?: boolean; /** False when a dialog opens over the page at once and hides the sidebar button from the accessibility tree. */ shell?: boolean; workspaceName?: string } = {}) {
  const workspaceId = `mock-workspace-${uniqueId()}`
  const user = { id: 'mock-e2e-admin', name: 'Alex Admin', email: 'alex@example.com' }
  const now = new Date().toISOString()
  const workspaces = {
    workspaces: [{ id: workspaceId, name: workspaceName, createdAt: now }, ...(ownsElsewhere ? [{ id: `${workspaceId}-own`, name: 'My own workspace', createdAt: now }] : [])],
    members: [
      { id: 'membership-admin', workspaceId, userId: user.id, email: user.email, name: user.name, role, status: 'active', isDefault: true, createdAt: now },
      ...(role === 'owner' ? [] : [{ id: 'membership-owner', workspaceId, userId: 'mock-e2e-owner', email: 'mai@example.com', name: 'Mai Tanaka', role: 'owner', status: 'active', isDefault: false, createdAt: now }]),
    ],
    joinCodes: [],
  }
  if (ownsElsewhere) workspaces.members.push({ id: 'membership-elsewhere', workspaceId: `${workspaceId}-own`, userId: user.id, email: user.email, name: user.name, role: 'owner', status: 'active', isDefault: false, createdAt: now })
  await page.addInitScript((flags) => {
    // The first-entry GitHub offer is quiet under automation unless a test asks for it.
    if (flags.githubPrompt) sessionStorage.setItem('e2e-github-prompt', 'on')
    // 'unavailable' makes the mock's GitHub App requests fail like a server that cannot read its stored App (503);
    // 'none' is a server nobody has set a GitHub App up on.
    if (flags.githubApp) sessionStorage.setItem('mock-github-app', flags.githubApp)
  }, { githubPrompt, githubApp })
  await page.addInitScript((seed) => {
    if (sessionStorage.getItem('e2e-seeded')) return
    localStorage.setItem('policy-desk.mock-auth.v1', JSON.stringify(seed.user))
    localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(seed.workspaces))
    if (seed.theme) localStorage.setItem('zentra-theme', seed.theme)
    sessionStorage.setItem('e2e-seeded', '1')
  }, { user, workspaces, theme })
  // A cold dev server compiles the app on the first visit, which can take a while on a busy machine.
  await page.goto(`/${workspaceId}${path}`)
  if (shell) await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible({ timeout: 60_000 })
  return { workspaceId, user }
}
