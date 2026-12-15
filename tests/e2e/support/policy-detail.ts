import type { Page } from '@playwright/test'
import { mockKeys } from './mock-team'

/** Changes a stored policy in the mock client, for states the UI cannot reach on its own (dates, status). */
export async function setMockPolicy(page: Page, id: string, changes: object) {
  await page.evaluate(([key, policyId, patch]) => {
    const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
    localStorage.setItem(key as string, JSON.stringify(policies.map((policy) => policy.id === policyId ? { ...policy, ...(patch as object) } : policy)))
  }, [mockKeys.policies, id, changes] as const)
}

/** The page's status bar, where the policy's state and its one action live. */
export const statusBar = (page: Page) => page.locator('#policy-status')
