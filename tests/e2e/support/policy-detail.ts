import { expect, type Page } from '@playwright/test'
import { mockKeys } from './mock-team'

/** Changes a stored policy in the mock client, for states the UI cannot reach on its own (dates, status). */
export async function setMockPolicy(page: Page, id: string, changes: object) {
  await page.evaluate(([key, policyId, patch]) => {
    const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
    localStorage.setItem(key as string, JSON.stringify(policies.map((policy) => policy.id === policyId ? { ...policy, ...(patch as object) } : policy)))
  }, [mockKeys.policies, id, changes] as const)
}

/** How many policy list requests the mock server has finished answering in this tab. */
export const policyListAnswers = (page: Page) =>
  page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies-done') ?? '0'))

/** Waits until a policy list request started after `answeredBefore` has finished answering. */
export async function waitForPolicyListAnswer(page: Page, answeredBefore: number) {
  await expect.poll(() => policyListAnswers(page)).toBeGreaterThan(answeredBefore)
}

/** The page's status bar, where the policy's state and its one action live. */
export const statusBar = (page: Page) => page.locator('#policy-status')

export type MockVersionSeed = {
  version: number
  description: string
  status?: 'draft' | 'pending' | 'active' | 'inactive' | 'rejected'
  /** `null` marks a legacy snapshot saved before text history recorded a date. */
  createdAt?: string | null
  createdByName?: string
  name?: string
  /** Leave out for a snapshot saved before policies had a severity. */
  severity?: 'low' | 'medium' | 'high'
}

/** Replaces a mock policy's stored version snapshots, for compare states the UI cannot build quickly. */
export async function seedMockVersions(page: Page, policyId: string, versions: MockVersionSeed[]) {
  await page.evaluate(([versionsKey, policiesKey, id, rows]) => {
    const policies = JSON.parse(localStorage.getItem(policiesKey) ?? '[]') as {
      id: string
      workspaceId: string
      name: string
      labels?: string[]
      effectiveFrom?: string | null
      effectiveUntil?: string | null
      status?: 'draft' | 'pending' | 'active' | 'inactive' | 'rejected'
      createdBy?: string
      ownerId?: string
    }[]
    const policy = policies.find((item) => item.id === id)
    if (!policy) throw new Error(`Policy ${id} is not stored`)
    const existing = JSON.parse(localStorage.getItem(versionsKey) ?? '[]') as { policyId: string }[]
    const seeded = rows.map((row) => ({
      id: `seed-${id}-${row.version}`,
      workspaceId: policy.workspaceId,
      policyId: id,
      version: row.version,
      name: row.name ?? policy.name,
      description: row.description,
      labels: policy.labels ?? [],
      severity: row.severity,
      effectiveFrom: policy.effectiveFrom ?? null,
      effectiveUntil: policy.effectiveUntil ?? null,
      status: row.status ?? policy.status ?? 'active',
      createdBy: row.createdAt === null ? null : policy.ownerId ?? 'mock-e2e-admin',
      createdByName: row.createdByName ?? policy.createdBy ?? 'Alex Admin',
      createdAt: row.createdAt === undefined ? new Date(Date.UTC(2026, 11, 10 + row.version)).toISOString() : row.createdAt,
    }))
    localStorage.setItem(versionsKey, JSON.stringify([...existing.filter((version) => version.policyId !== id), ...seeded]))
  }, [mockKeys.versions, mockKeys.policies, policyId, versions] as const)
}
