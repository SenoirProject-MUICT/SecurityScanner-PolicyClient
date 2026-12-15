import { openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('Policy deletion permissions', () => {
  test('only writers see the Edit and Remove buttons on policy details @regression', async ({ team }) => {
    const activeId = await team.createPolicy('admin', 'Active policy', 'publish')
    const draftId = await team.createPolicy('admin', 'Draft policy', 'draft')

    const member = await team.as('member')
    await openPolicy(member, team, activeId)
    await expect(member.getByRole('button', { name: 'Edit' })).toHaveCount(0)
    await expect(member.getByRole('button', { name: 'Remove' })).toHaveCount(0)

    await openPolicy(member, team, draftId)
    await expect(member.getByRole('button', { name: 'Edit' })).toHaveCount(0)
    await expect(member.getByRole('button', { name: 'Remove' })).toHaveCount(0)

    const admin = await team.as('admin')
    await openPolicy(admin, team, activeId)
    await expect(admin.getByRole('button', { name: 'Edit' })).toBeVisible()
    await expect(admin.getByRole('button', { name: 'Remove' })).toBeVisible()
  })
})
