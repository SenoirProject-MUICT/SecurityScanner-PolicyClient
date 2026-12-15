import type { Page } from '@playwright/test'
import { openPolicies, policyCard } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'

/** The status fixture dates are only editable in the mock client's own storage. */
async function setMockPolicy(page: Page, id: string, changes: object) {
  await page.evaluate(([key, id, changes]) => {
    const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
    localStorage.setItem(key as string, JSON.stringify(policies.map((policy) => policy.id === id ? { ...policy, ...(changes as object) } : policy)))
  }, [mockKeys.policies, id, changes] as const)
}

const statuses = [
  { name: 'Draft policy', label: 'Draft', status: 'draft', effectiveFrom: null, effectiveUntil: null },
  { name: 'Running policy', label: 'Active', status: 'active', effectiveFrom: null, effectiveUntil: null },
  { name: 'Future policy', label: 'Scheduled', status: 'active', effectiveFrom: '2099-01-01', effectiveUntil: null },
  { name: 'Expired policy', label: 'Inactive', status: 'active', effectiveFrom: null, effectiveUntil: '2000-01-01' },
] as const

test.describe('policy status badges', () => {
  test.skip(({ mode }) => mode !== 'mock', 'edits the mock client’s stored status and dates')

  test('each status has an icon and a readable label, so colour is never the only signal @regression @a11y', async ({ team }) => {
    const ids: string[] = []
    for (const { name } of statuses) ids.push(await team.createPolicy('security_admin', name, 'draft'))
    const page = await team.as('admin')
    for (const [index, changes] of statuses.entries()) {
      await setMockPolicy(page, ids[index], {
        status: changes.status,
        effectiveFrom: changes.effectiveFrom,
        effectiveUntil: changes.effectiveUntil,
      })
    }
    await openPolicies(page, team)

    for (const { name, label } of statuses) {
      const badge = policyCard(page, name).locator('.policy-status')
      await expect(badge, name).toHaveText(label)
      await expect(policyCard(page, name), name).toHaveAccessibleName(new RegExp(label))
      await expect(badge.locator('svg'), name).toHaveCount(1)
      await expect(badge.locator('svg'), name).toHaveAttribute('aria-hidden', 'true')
    }
  })
})
