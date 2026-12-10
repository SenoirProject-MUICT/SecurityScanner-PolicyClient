import type { Page } from '@playwright/test'
import { expect, NOW, settle, type Theme } from './fixtures'

// The mock client keeps everything in localStorage. These mirror its keys and shapes.
const user = { id: 'mock-demo-user', name: 'Alex Morgan', email: 'alex@zentra.demo' }
// The mock client attaches its sample policies to the demo user's workspace, so use that id.
export const workspaceId = `mock-workspace-${hash(user.id)}`

type Seed = {
  theme: Theme
  signedIn?: boolean
  workspaces?: number
  review?: boolean
  workspaceName?: string
  /** Leave out to get the app's sample policies. */
  policies?: object[]
}

export function pendingPolicy() {
  const at = new Date(NOW.getTime() - 86_400_000).toISOString()
  return { id: 'visual-pending', workspaceId, name: 'Access control', description: 'Give people only the access their work needs, and remove it when the work ends.', labels: ['Security'], status: 'pending', effectiveFrom: null, effectiveUntil: null, ownerId: user.id, createdBy: user.name, createdAt: at, updatedAt: at, version: 1, submittedBy: user.id, submittedAt: at }
}

/** Seeds the browser once, then opens a path. "/…" paths are used as is; others sit under the workspace. */
export async function openApp(page: Page, path: string, { theme, signedIn = true, workspaces = 1, review = false, workspaceName = 'Acme Security', policies }: Seed) {
  const createdAt = '2026-06-01T09:00:00.000Z'
  const list = Array.from({ length: workspaces }, (_, index) => ({ id: index ? `${workspaceId}-${index + 1}` : workspaceId, name: [workspaceName, 'Design Guild'][index], createdAt, policyReviewEnabled: review }))
  const storage: Record<string, string> = { 'zentra-theme': theme }
  if (signedIn) storage['policy-desk.mock-auth.v1'] = JSON.stringify(user)
  storage['policy-desk.mock-workspaces.v1'] = JSON.stringify({
    workspaces: list,
    members: list.map((workspace, index) => ({ id: `membership-${index}`, workspaceId: workspace.id, userId: user.id, email: user.email, name: user.name, role: 'admin', status: 'active', isDefault: index === 0, createdAt })),
    joinCodes: [],
  })
  if (policies) storage['policy-desk.policies.v2'] = JSON.stringify(policies)
  await page.addInitScript((values) => {
    if (sessionStorage.getItem('visual-seeded')) return
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
    sessionStorage.setItem('visual-seeded', '1')
  }, storage)
  await page.goto(path.startsWith('/') ? path : `/${workspaceId}${path ? `/${path}` : ''}`)
  await settle(page)
}

/** The whole page, once the given content has appeared and nothing is still loading. */
export async function expectPage(page: Page, name: string, ...ready: string[]) {
  for (const text of ready) await expect(page.getByText(text, { exact: false }).first()).toBeVisible()
  await settle(page)
  await page.mouse.move(0, 0)
  await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true })
}

function hash(value: string) {
  let result = 2166136261
  for (const character of value) result = Math.imul(result ^ character.charCodeAt(0), 16777619)
  return (result >>> 0).toString(36)
}
