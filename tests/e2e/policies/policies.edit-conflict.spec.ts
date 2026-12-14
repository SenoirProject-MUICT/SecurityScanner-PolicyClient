import type { Page } from '@playwright/test'
import { openPolicies, policyCard } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'

/** Stands in for another person saving the policy after this list was read. */
async function saveElsewhere(page: Page, id: string, name: string) {
  await page.evaluate(([key, id, name]) => {
    const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string; version: number; updatedAt: string }[]
    localStorage.setItem(key as string, JSON.stringify(policies.map((policy) => policy.id === id
      ? { ...policy, name, version: policy.version + 1, updatedAt: new Date().toISOString() }
      : policy)))
  }, [mockKeys.policies, id, name] as const)
}

test.describe('editing a policy from the library', () => {
  test.skip(({ mode }) => mode !== 'mock', 'edits the mock client’s stored version')

  test('recovers from a stale version with Load latest, then saves @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Conflict policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await policyCard(page, 'Conflict policy').click({ button: 'right' })
    await page.getByRole('menu').getByRole('menuitem').filter({ hasText: 'Edit' }).click()

    const editor = page.getByRole('dialog', { name: 'Update policy' })
    await expect(editor.getByLabel('Policy name')).toHaveValue('Conflict policy')

    await saveElsewhere(page, id, 'Changed elsewhere')
    await editor.getByLabel('Policy name').fill('My local edit')
    await editor.getByRole('button', { name: 'Save changes' }).click()

    const conflict = editor.getByRole('alert')
    await expect(conflict).toContainText('This policy changed while you were working on it.')
    await expect(conflict.getByRole('button', { name: 'Load latest' })).toBeVisible()

    await conflict.getByRole('button', { name: 'Load latest' }).click()
    await expect(editor.getByLabel('Policy name')).toHaveValue('Changed elsewhere')
    await expect(editor.getByRole('alert')).toHaveCount(0)

    await editor.getByLabel('Policy name').fill('Retried edit')
    await editor.getByRole('button', { name: 'Save changes' }).click()

    await expect(page.getByText('Policy updated')).toBeVisible()
    await expect(editor).toBeHidden()
    await expect(policyCard(page, 'Retried edit')).toBeVisible()
  })
})
