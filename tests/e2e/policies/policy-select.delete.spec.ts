import type { Page } from '@playwright/test'
import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'

const selectButton = (page: Page) => page.getByRole('button', { name: 'Select', exact: true })
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selection' })
const rowCheckbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true })

test.describe('bulk delete policies', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('deletes up to 10 policies after showing their names without typing the count @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Delete me one', 'publish')
    await team.createPolicy('admin', 'Delete me two', 'publish')
    await team.createPolicy('admin', 'Keep me safe', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await selectButton(page).click()
    await rowCheckbox(page, 'Delete me one').click()
    await rowCheckbox(page, 'Delete me two').click()
    await bar(page).getByRole('button', { name: 'Delete' }).click()

    const dialog = page.getByRole('alertdialog', { name: 'Delete 2 policies?' })
    await expect(dialog).toContainText('You can’t get them back. To stop a policy but keep it, turn it off.')
    await expect(dialog).toContainText('Delete me one')
    await expect(dialog).toContainText('Delete me two')
    await expect(dialog.getByRole('textbox')).toHaveCount(0)

    const confirm = dialog.getByRole('button', { name: 'Delete 2 policies' })
    await expect(confirm).toBeEnabled()
    await confirm.click()

    await expect(page.getByText('2 policies deleted')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Delete me one' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Delete me two' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Keep me safe' })).toBeVisible()
  })

  test('requires typing the exact number before deleting more than 10 policies @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Template', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await page.evaluate(
      ([policiesKey, wsId]) => {
        const now = new Date().toISOString()
        const existing = JSON.parse(localStorage.getItem(policiesKey) ?? '[]') as { ownerId: string; createdBy: string }[]
        const template = existing[0]
        const rows = Array.from({ length: 12 }, (_, i) => ({
          id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
          workspaceId: wsId,
          name: `Policy item ${i + 1}`,
          description: 'To be deleted.',
          labels: [],
          severity: 'medium',
          status: 'active',
          effectiveFrom: null,
          effectiveUntil: null,
          ownerId: template?.ownerId ?? 'mock-e2e-admin',
          createdBy: template?.createdBy ?? 'Alex Admin',
          createdAt: now,
          updatedAt: now,
          version: 1,
          submittedBy: null,
          submittedAt: null,
        }))
        localStorage.setItem(policiesKey, JSON.stringify(rows))
      },
      [mockKeys.policies, team.workspaceId] as const,
    )
    await openPolicies(page, team)

    await selectButton(page).click()
    await bar(page).getByRole('button', { name: /Select all 12/ }).click()
    await bar(page).getByRole('button', { name: 'Delete' }).click()

    const dialog = page.getByRole('alertdialog', { name: 'Delete 12 policies?' })
    const input = dialog.getByLabel('Type 12 to delete them')
    const confirm = dialog.getByRole('button', { name: 'Delete 12 policies' })
    await expect(confirm).toBeDisabled()
    await input.fill('11')
    await expect(confirm).toBeDisabled()
    await input.fill('12')
    await expect(confirm).toBeEnabled()
    await confirm.click()

    await expect(page.getByText('12 policies deleted')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Write your first policy' })).toBeVisible()
  })
})
