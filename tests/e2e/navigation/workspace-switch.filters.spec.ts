import type { Page } from '@playwright/test'
import { heading } from '../support/app'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { button } from '../support/onboarding'
import { workspaceMenuButton } from '../support/sidebar'

/** Adds a published policy to the mock client's store, as if that workspace already had one. */
async function seedPolicy(page: Page, workspaceId: string, name: string) {
  await page.evaluate(({ workspaceId, name }) => {
    const key = 'policy-desk.policies.v2'
    const policies = JSON.parse(localStorage.getItem(key) ?? '[]') as object[]
    const now = new Date().toISOString()
    policies.push({
      id: `policy-${name.replace(/\s+/g, '-').toLowerCase()}`, workspaceId, name, description: '', labels: [],
      status: 'active', effectiveFrom: null, effectiveUntil: null, ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin',
      createdAt: now, updatedAt: now, version: 1, submittedBy: null, submittedAt: null,
    })
    localStorage.setItem(key, JSON.stringify(policies))
  }, { workspaceId, name })
}

test.describe('switching workspaces from a filtered policy list', () => {
  test('drops the old workspace filters so the new workspace shows its policies @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'the mock client can seed two workspaces without a backend')

    const first = await openMockWorkspace(page)
    await page.goto('/')
    await expect(heading(page, 'Choose a workspace')).toBeVisible()
    await button(page, 'Create workspace').click()
    await page.getByLabel('Workspace name').fill('Second team')
    await button(page, 'Create workspace').click()
    await expect(page.getByLabel('Workspace menu, currently Second team')).toBeVisible()
    const secondId = new URL(page.url()).pathname.split('/')[1]
    await seedPolicy(page, secondId, 'Target workspace policy')

    // The first workspace is filtered by a label, a search, a status and a page that only apply to it.
    await page.goto(`/${first.workspaceId}/policies?label=source-only-label&q=needle&status=draft&page=2`)
    await expect(page.getByRole('button', { name: 'Filter by label: source-only-label' })).toBeVisible()

    await workspaceMenuButton(page).click()
    await page.getByRole('menuitemradio', { name: 'Second team' }).click()

    // Same section, but no leftovers from the old workspace's view.
    await expect(page).toHaveURL(new RegExp(`/${secondId}/policies$`))
    expect(new URL(page.url()).search).toBe('')
    await expect(page.getByText('Target workspace policy', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Filter by label: All labels' })).toBeVisible()
  })
})
