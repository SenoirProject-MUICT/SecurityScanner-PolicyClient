import { expect, test } from '../support/fixtures'
import { nameField, rowMenu } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page role gating lives in the web client; these run against the mock client.')

test.describe('Label permissions', () => {
  test('a member can create labels and view policy counts, but cannot rename or remove labels @regression', async ({ team }) => {
    const page = await team.as('member')
    await page.evaluate(({ workspaceId }) => {
      const now = new Date().toISOString()
      localStorage.setItem('policy-desk.labels.v1', JSON.stringify([
        { id: 'label-1', workspaceId, name: 'Compliance', ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now },
        { id: 'label-2', workspaceId, name: 'Security', ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now },
      ]))
      localStorage.setItem('policy-desk.policies.v2', JSON.stringify([
        { id: 'p1', workspaceId, name: 'Access control', description: '', labels: ['Security'], status: 'active', effectiveFrom: null, effectiveUntil: null, ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now, updatedAt: now, version: 1, submittedBy: null, submittedAt: null },
      ]))
    }, { workspaceId: team.workspaceId })

    await page.goto(`/${team.workspaceId}/labels`)
    await expect(page.getByText('Security')).toBeVisible()
    await expect(page.getByText('Compliance')).toBeVisible()

    // Members cannot click the label name to rename it.
    await expect(page.getByRole('button', { name: 'Rename Security' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Rename Compliance' })).toHaveCount(0)

    // Unused label has no actions menu at all for non-admins.
    await expect(rowMenu(page, 'Compliance')).toHaveCount(0)

    // Used label menu only offers viewing policies, not Rename or Remove label.
    await rowMenu(page, 'Security').click()
    await expect(page.getByRole('menuitem', { name: 'View 1 policy' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: 'Remove label…' })).toHaveCount(0)
    await page.keyboard.press('Escape')

    // Members can still create new labels.
    await page.getByRole('button', { name: 'New label' }).click()
    await nameField(page).fill('Privacy')
    await nameField(page).press('Enter')
    await expect(page.getByRole('table', { name: 'Labels' }).getByText('Privacy')).toBeVisible()
  })
})
