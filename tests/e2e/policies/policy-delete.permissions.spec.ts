import { openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('Policy deletion permissions', () => {
  test('only writers see the Edit and Remove buttons on policy details @regression', async ({ team }) => {
    const activeId = await team.createPolicy('admin', 'Active policy', 'publish')
    const draftId = await team.createPolicy('admin', 'Draft policy', 'draft')

    const member = await team.as('member')
    await openPolicy(member, team, activeId)
    await expect(member.getByRole('button', { name: 'Edit' })).toHaveCount(0)
    await expect(member.getByRole('button', { name: 'More actions' })).toBeVisible()
    await member.getByRole('button', { name: 'More actions' }).click()
    await expect(member.getByRole('menuitem', { name: 'Remove policy…' })).toHaveCount(0)
    await member.keyboard.press('Escape')

    await openPolicy(member, team, draftId)
    await expect(member.getByRole('button', { name: 'Edit' })).toHaveCount(0)
    await expect(member.getByRole('button', { name: 'More actions' })).toBeVisible()
    await member.getByRole('button', { name: 'More actions' }).click()
    await expect(member.getByRole('menuitem', { name: 'Remove policy…' })).toHaveCount(0)
    await member.keyboard.press('Escape')

    const admin = await team.as('admin')
    await openPolicy(admin, team, activeId)
    await expect(admin.getByRole('button', { name: 'Edit' })).toBeVisible()
    await admin.getByRole('button', { name: 'More actions' }).click()
    await expect(admin.getByRole('menuitem', { name: 'Remove policy…' })).toBeVisible()
  })
})
