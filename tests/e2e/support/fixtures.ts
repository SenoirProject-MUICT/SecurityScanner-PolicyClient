import { randomUUID } from 'node:crypto'
import { test as base, type BrowserContext, type Page } from '@playwright/test'
import { createMockTeam } from './mock-team'
import { createStackTeam } from './stack-team'

export { expect } from '@playwright/test'

export type Mode = 'mock' | 'stack'
export type Options = { mode: Mode }
/** The seeded personas. 'admin' is the workspace owner and 'member' a reviewer; 'security_admin' is the third. */
export type Role = 'admin' | 'member' | 'security_admin'
/** The same personas by their role names, so new specs can say what they mean. */
export type Persona = Role | 'owner' | 'reviewer'
export type Status = 'draft' | 'pending' | 'active' | 'inactive' | 'rejected'
export type PolicyState = { id: string; status: Status; version: number }

/** 'owner' is the seeded admin persona; 'reviewer' the seeded member. */
export const personaOf = (persona: Persona): Role => persona === 'owner' ? 'admin' : persona === 'reviewer' ? 'member' : persona

/**
 * A fresh workspace with one owner, one reviewer and one security admin, in either data mode.
 * Seeding sets up preconditions; the behaviour under test should go through the page.
 */
export type Team = {
  workspaceId: string
  /** A page signed in as that person. In mock mode all share one browser, so navigate after switching. */
  as(persona: Persona): Promise<Page>
  setReview(enabled: boolean): Promise<void>
  /** Creates a policy as that person; "publish" follows the current review setting. */
  createPolicy(persona: Persona, name: string, save?: 'draft' | 'publish'): Promise<string>
  reject(policyId: string, reason: string): Promise<void>
  promoteMember(): Promise<void>
  policy(name: string): Promise<PolicyState | undefined>
  /** History actions for a policy, oldest first. */
  history(policyId: string): Promise<string[]>
}

export type StackPerson = { token: string; id: string; email: string }
export type StackTeam = Team & { people: Record<Role, StackPerson> }

export const uniqueId = () => randomUUID().slice(0, 8)

export const test = base.extend<Options & { team: Team }>({
  mode: ['mock', { option: true }],
  team: async ({ mode, page, browser, baseURL, viewport }, use) => {
    const extra: BrowserContext[] = []
    const newPage = async () => {
      const context = await browser.newContext({ baseURL, viewport })
      extra.push(context)
      return context.newPage()
    }
    await use(mode === 'mock' ? await createMockTeam(page) : await createStackTeam(page, newPage))
    await Promise.all(extra.map((context) => context.close()))
  },
})
