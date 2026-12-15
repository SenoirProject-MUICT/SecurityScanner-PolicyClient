import { expect, test, uniqueId } from '../support/fixtures'
import { apiSignUp, apiWorkspaceAction } from '../support/stack-team'
import { emailOf, memberRow, memberRows, openMemberMenu, openTeam, roleSelect } from '../support/team-page'

const option = (name: string) => ({ name: new RegExp(`^${name}`) })

test('the owner cannot be demoted, deactivated or removed @regression', async ({ team, mode }) => {
  const page = await openTeam(team)
  const me = emailOf(team, mode, 'admin')
  await expect(roleSelect(page, me)).toBeDisabled()
  await openMemberMenu(page, me)
  await expect(page.getByRole('menuitem', { name: 'Deactivate' })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: 'Remove from workspace…' })).toBeDisabled()
  await expect(page.getByRole('menu').getByText(/You’re the only active admin/)).toBeVisible()
})

test('an admin changes a role from the row @smoke', async ({ team, mode }) => {
  const page = await openTeam(team)
  const them = emailOf(team, mode, 'member')
  await roleSelect(page, them).click()
  await expect(page.getByRole('option', option('Admin'))).toContainText('Manages policies')
  await page.getByRole('option', option('Admin')).click()
  await expect(page.getByText('Member role updated')).toBeVisible()
  await page.reload()
  await expect(roleSelect(page, them)).toContainText('Admin')
})

test('the owner stays locked with another writer, who can be demoted back @regression', async ({ team, mode }) => {
  await team.promoteMember()
  const page = await openTeam(team)
  const me = emailOf(team, mode, 'admin')
  const them = emailOf(team, mode, 'member')

  // Ownership, not a "last admin" count, keeps the owner's row locked.
  await expect(roleSelect(page, me)).toBeDisabled()
  await openMemberMenu(page, me)
  await expect(page.getByRole('menuitem', { name: 'Deactivate' })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: 'Remove from workspace…' })).toBeDisabled()
  // Close the menu so it does not cover the next row's role select.
  await page.keyboard.press('Escape')

  await roleSelect(page, them).click()
  await page.getByRole('option', option('Member')).click()
  await expect(page.getByText('Member role updated')).toBeVisible()
  await page.reload()
  await expect(roleSelect(page, them)).toContainText('Member')
})

test('the owner’s own deactivate stays locked even with another writer @regression', async ({ team, mode }) => {
  await team.promoteMember()
  const page = await openTeam(team)
  const me = emailOf(team, mode, 'admin')

  await openMemberMenu(page, me)
  await expect(page.getByRole('menuitem', { name: 'Deactivate' })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: 'Remove from workspace…' })).toBeDisabled()
  await expect(memberRow(page, me).getByText('Owner', { exact: true })).toBeVisible()
})

test('a member is deactivated and reactivated from the row menu @regression', async ({ team, mode }) => {
  const page = await openTeam(team)
  const them = emailOf(team, mode, 'member')
  await openMemberMenu(page, them)
  await page.getByRole('menuitem', { name: 'Deactivate' }).click()
  await expect(memberRow(page, them).getByText('Deactivated')).toBeVisible()
  await openMemberMenu(page, them)
  await page.getByRole('menuitem', { name: 'Reactivate' }).click()
  await expect(page.getByText('Member reactivated')).toBeVisible()
  await expect(memberRow(page, them).getByText('Deactivated')).toHaveCount(0)
})

test('removing a member is confirmed, and focus stays on the page @regression', async ({ team, mode }) => {
  const page = await openTeam(team)
  const them = emailOf(team, mode, 'member')
  const confirm = page.getByRole('alertdialog', { name: 'Remove this member?' })

  await openMemberMenu(page, them)
  await page.getByRole('menuitem', { name: 'Remove from workspace…' }).click()
  await expect(confirm).toContainText(/active join codes/i)
  await expect(confirm).toContainText(/deactivate/i)
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(memberRow(page, them).getByRole('button', { name: /^Actions for / })).toBeFocused()

  await openMemberMenu(page, them)
  await page.getByRole('menuitem', { name: 'Remove from workspace…' }).click()
  await confirm.getByRole('button', { name: 'Remove member' }).click()
  await expect(memberRows(page)).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Invite member' })).toBeFocused()
})

test('inviting an unregistered email explains to share a join code @smoke', async ({ team }) => {
  const page = await openTeam(team)
  const email = `invite-${uniqueId()}@example.com`
  await page.getByRole('button', { name: 'Invite member' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite a member' })
  await expect(dialog).toContainText(/join code/i)
  await dialog.getByLabel('Email address').fill(email)
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  await expect(dialog.getByRole('alert')).toContainText(/join code/i)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(memberRow(page, email)).toHaveCount(0)
})

test('the invite form offers no role choice @smoke', async ({ team }) => {
  const page = await openTeam(team)
  await page.getByRole('button', { name: 'Invite member' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite a member' })

  await expect(dialog).toContainText(/accept/i)
  await expect(dialog.getByRole('combobox')).toHaveCount(0)

  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
})

test('inviting an existing account creates a pending invitation @regression', async ({ team, mode }) => {
  test.skip(mode !== 'stack', 'the mock client has no separate accounts')
  const { email, token } = await apiSignUp('Casey Existing', `existing-${uniqueId()}@example.com`)
  const page = await openTeam(team)
  await page.getByRole('button', { name: 'Invite member' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite a member' })
  await dialog.getByLabel('Email address').fill(email)
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  await expect(page.getByText('Invitation sent')).toBeVisible()
  await expect(dialog).toBeHidden()
  await expect(memberRow(page, email).getByText('Casey Existing')).toBeVisible()
  await expect(memberRow(page, email).getByText('Invited')).toBeVisible()
  await expect(memberRows(page)).toHaveCount(3)

  // The invitation grants nothing until the invited account accepts it.
  const listed = await apiWorkspaceAction(token, { action: 'list-workspaces' })
  expect(listed.workspaces).toEqual([])
})
