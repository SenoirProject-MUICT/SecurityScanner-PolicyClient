import type { Page } from '@playwright/test'
import { expect } from './fixtures'
import { openMockWorkspace } from './mock-workspace'

/** The sidebar's two cards: the setup guide and the new-version ticket. */
export const setupCard = (page: Page) => page.getByRole('complementary', { name: 'Set up E2E workspace' })
export const setupChoice = (page: Page) => page.getByRole('complementary', { name: 'Hide setup guide' })
export const setupRow = (page: Page) => page.getByRole('button', { name: /^Setup guide:/ })
export const updateCard = (page: Page) => page.getByRole('complementary', { name: 'New version available' })
export const updateChoice = (page: Page) => page.getByRole('complementary', { name: 'Hide this update' })
export const updateRow = (page: Page) => page.getByRole('button', { name: /^(Version .* is out|Updating to|Update didn’t finish|.* needs a manual update)/ })

type Seed = {
  /** Policies in the workspace. */
  policies?: number
  /** Policies that were added and then deleted: the workspace keeps their history. */
  removed?: number
  /** People besides the owner. */
  others?: number
  /** What the owner's setup record holds: started here, or nothing. */
  setup?: 'open' | 'none' | { state: 'snoozed'; until: number } | { state: 'off' }
  role?: 'owner' | 'reviewer'
}

/** A mock workspace owned by the signed-in person, with the data setup is read from. */
export async function openCardsWorkspace(page: Page, seed: Seed = {}, options: Parameters<typeof openMockWorkspace>[1] = {}) {
  const opened = await openMockWorkspace(page, { path: '/policies', ...options })
  await seedCards(page, opened.workspaceId, opened.user.id, seed)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
  return opened
}

/** Changes what setup is read from. Reload afterwards. */
export async function seedCards(page: Page, workspaceId: string, userId: string, seed: Seed) {
  await page.evaluate(({ workspaceId, userId, seed }) => {
    const key = 'policy-desk.mock-workspaces.v1'
    const data = JSON.parse(localStorage.getItem(key)!) as { members: Array<Record<string, unknown>> }
    const now = new Date().toISOString()
    data.members = data.members.filter((member) => !String(member.id).startsWith('membership-other-'))
    if (seed.role) data.members[0].role = seed.role
    for (let index = 0; index < (seed.others ?? 0); index += 1) {
      data.members.push({ id: `membership-other-${index}`, workspaceId, userId: `other-${index}`, email: `other${index}@example.com`, name: `Other ${index}`, role: 'reviewer', status: 'active', isDefault: false, createdAt: now })
    }
    localStorage.setItem(key, JSON.stringify(data))
    localStorage.setItem('policy-desk.policies.v2', JSON.stringify(Array.from({ length: seed.policies ?? 0 }, (_, index) => ({
      id: `policy-${index}`, workspaceId, name: `Policy ${index}`, description: '', labels: [], status: 'active', effectiveFrom: null, effectiveUntil: null,
      ownerId: userId, createdBy: 'Alex Admin', createdAt: now, updatedAt: now, version: 1, submittedBy: null, submittedAt: null,
    }))))
    if (seed.removed) {
      localStorage.setItem('policy-desk.activity.v1', JSON.stringify(Array.from({ length: seed.removed }, (_, index) => ({
        id: `activity-${index}`, workspaceId, policyId: `gone-${index}`, policyName: `Gone ${index}`, type: 'removed', occurredAt: now,
      }))))
    }
    const setupKey = `policydesk-setup:v1:${userId}:${workspaceId}`
    const setup = seed.setup ?? 'open'
    if (setup === 'none') localStorage.removeItem(setupKey)
    else localStorage.setItem(setupKey, setup === 'open' ? 'open' : JSON.stringify(setup))
  }, { workspaceId, userId, seed })
}
