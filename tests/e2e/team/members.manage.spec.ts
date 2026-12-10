import { expect, test, uniqueId } from '../support/fixtures'
import { apiSignUp } from '../support/stack-team'
import { emailOf, memberRow, memberRows, openMemberMenu, openTeam, roleSelect } from '../support/team-page'

const option = (name: string) => ({ name: new RegExp(`^${name}`) })

test('the only active admin cannot be demoted, deactivated or removed @regression', async ({ team, mode }) => {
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
  await expect(page.getByRole('option', option('Admin'))).toContainText('Manages members')
  await page.getByRole('option', option('Admin')).click()
  await expect(page.getByText('Member role updated')).toBeVisible()
  await page.reload()
  await expect(roleSelect(page, them)).toContainText('Admin')
})

test('giving up your own admin role asks first @regression', async ({ team, mode }) => {
  await team.promoteMember()
  const page = await openTeam(team)
  const me = emailOf(team, mode, 'admin')
  const confirm = page.getByRole('alertdialog', { name: 'Make yourself a member?' })

  await roleSelect(page, me).click()
  await page.getByRole('option', option('Member')).click()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toBeHidden()
  await expect(roleSelect(page, me)).toContainText('Admin')
  await expect(roleSelect(page, me)).toBeFocused()

  await roleSelect(page, me).click()
  await page.getByRole('option', option('Member')).click()
  await confirm.getByRole('button', { name: 'Become a member' }).click()
  await expect(page.getByRole('button', { name: 'Invite member' })).toHaveCount(0)
  await expect(memberRow(page, me).getByText('Member', { exact: true })).toBeVisible()
})

test('deactivating yourself asks first @regression', async ({ team, mode }) => {
  await team.promoteMember()
  const page = await openTeam(team)
  await openMemberMenu(page, emailOf(team, mode, 'admin'))
  await page.getByRole('menuitem', { name: 'Deactivate' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Deactivate yourself?' })
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toBeHidden()
  await expect(memberRow(page, emailOf(team, mode, 'admin')).getByText('Deactivated')).toHaveCount(0)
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

test('an invitation is listed as Invited and can be cancelled @smoke', async ({ team, mode }) => {
  // The verify stack runs without a mail server, so the real API cannot invite a new address there.
  test.skip(mode === 'stack', 'needs a mail server')
  const page = await openTeam(team)
  const email = `invite-${uniqueId()}@example.com`
  await page.getByRole('button', { name: 'Invite member' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite a member' })
  await dialog.getByLabel('Email address').fill(email)
  await dialog.getByRole('combobox', { name: 'Workspace role' }).click()
  await page.getByRole('option', option('Admin')).click()
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  await expect(dialog).toBeHidden()
  await expect(memberRow(page, email).getByText('Invited')).toBeVisible()
  await expect(roleSelect(page, email)).toContainText('Admin')
  await expect(page.getByText('2 active · 1 invited')).toBeVisible()

  await openMemberMenu(page, email)
  await expect(page.getByRole('menuitem')).toHaveCount(1)
  await page.getByRole('menuitem', { name: 'Cancel invitation…' }).click()
  await page.getByRole('alertdialog', { name: 'Cancel this invitation?' }).getByRole('button', { name: 'Cancel invitation' }).click()
  await expect(memberRow(page, email)).toHaveCount(0)
})

test('inviting an existing account adds it as an active member @regression', async ({ team, mode }) => {
  test.skip(mode !== 'stack', 'the mock client has no separate accounts')
  const { email } = await apiSignUp('Casey Existing', `existing-${uniqueId()}@example.com`)
  const page = await openTeam(team)
  await page.getByRole('button', { name: 'Invite member' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite a member' })
  await dialog.getByLabel('Email address').fill(email)
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  await expect(dialog).toBeHidden()
  await expect(memberRow(page, email).getByText('Casey Existing')).toBeVisible()
  await expect(memberRow(page, email).getByText('Invited')).toHaveCount(0)
  await expect(memberRows(page)).toHaveCount(3)
})
