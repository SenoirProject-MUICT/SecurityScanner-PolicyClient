import { randomUUID } from 'node:crypto'
import { test as base, type BrowserContext, type Page } from '@playwright/test'
import { createMockTeam } from './mock-team'
import { createStackTeam } from './stack-team'

export { expect } from '@playwright/test'

export type Mode = 'mock' | 'stack'
export type Options = { mode: Mode }
export type Role = 'admin' | 'member'
export type Status = 'draft' | 'pending' | 'active' | 'inactive' | 'rejected'
export type PolicyState = { id: string; status: Status; version: number }

/**
 * A fresh workspace with one admin and one member, in either data mode. Seeding sets up
 * preconditions; the behaviour under test should go through the page.
 */
export type Team = {
  workspaceId: string
  /** A page signed in as that person. In mock mode both share one browser, so navigate after switching. */
  as(role: Role): Promise<Page>
  setReview(enabled: boolean): Promise<void>
  /** Creates a policy as that person; "publish" follows the current review setting. */
  createPolicy(role: Role, name: string, save?: 'draft' | 'publish'): Promise<string>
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
