import { expect, test, uniqueId } from '../support/fixtures'
import { apiSignUp, apiWorkspaceAction } from '../support/stack-team'
import { emailOf, memberRow, memberRows, openMemberMenu, openTeam, roleSelect } from '../support/team-page'

const option = (name: string) => ({ name: new RegExp(`^${name}`) })

test('the owner row offers no role select and no actions @regression', async ({ team, mode }) => {
  const page = await openTeam(team)
  const me = emailOf(team, mode, 'admin')
  await expect(memberRow(page, me).getByText('Owner', { exact: true })).toBeVisible()
  await expect(roleSelect(page, me)).toHaveCount(0)
  await expect(memberRow(page, me).getByRole('button', { name: /^Actions for / })).toHaveCount(0)
})

test('an admin changes a role from the row @smoke', async ({ team, mode }) => {
  const page = await openTeam(team)
  const them = emailOf(team, mode, 'member')
  await roleSelect(page, them).click()
  await expect(page.getByRole('option', option('Security admin'))).toContainText('Manages policies')
  await page.getByRole('option', option('Security admin')).click()
  await expect(page.getByText('Member role updated')).toBeVisible()
  await page.reload()
  await expect(roleSelect(page, them)).toContainText('Security admin')
})

test('the role select offers only Security admin and Reviewer, never Owner @regression', async ({ team, mode }) => {
  const page = await openTeam(team)
  await roleSelect(page, emailOf(team, mode, 'member')).click()
  await expect(page.getByRole('option')).toHaveCount(2)
  await expect(page.getByRole('option', option('Security admin'))).toContainText('Manages policies, labels and pull requests')
  await expect(page.getByRole('option', option('Reviewer'))).toContainText('can’t change anything')
  await expect(page.getByRole('option', { name: /^Owner/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('a security admin can be demoted back to Reviewer @regression', async ({ team, mode }) => {
  const page = await openTeam(team)
  const them = emailOf(team, mode, 'security_admin')
  await roleSelect(page, them).click()
  await page.getByRole('option', option('Reviewer')).click()
  await expect(page.getByText('Member role updated')).toBeVisible()
  await page.reload()
  await expect(roleSelect(page, them)).toContainText('Reviewer')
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
  await expect(memberRows(page)).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Invite people' })).toBeFocused()
})

test('inviting an email creates a one-time personal link @smoke', async ({ team }) => {
  const page = await openTeam(team)
  const email = `invite-${uniqueId()}@example.com`
  await page.getByRole('button', { name: 'Invite people' }).click()
  const formDialog = page.getByRole('dialog', { name: 'Invite a member' })
  await formDialog.getByLabel('Email address').fill(email)
  await formDialog.getByRole('button', { name: /^(Send invitation|Create invite link)$/ }).click()
  const resultDialog = page.getByRole('dialog')
  await expect(resultDialog.getByLabel('Link')).toBeVisible()
  await expect(resultDialog.getByLabel('Link')).toHaveValue(/\/invite#token=[A-Za-z0-9_-]{43}$/)
  await resultDialog.getByRole('button', { name: 'Done' }).click()
  await expect(resultDialog).toBeHidden()
  await expect(page.getByRole('list', { name: 'Invitations' }).getByText(email)).toBeVisible()
  await expect(memberRow(page, email)).toHaveCount(0)
})

test('the invite form offers no role choice @smoke', async ({ team }) => {
  const page = await openTeam(team)
  await page.getByRole('button', { name: 'Invite people' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite a member' })

  await expect(dialog).toContainText('as a Reviewer')
  await expect(dialog.getByRole('combobox')).toHaveCount(0)

  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
})

test('inviting an existing account grants no access until the link is accepted @regression', async ({ team, mode }) => {
  test.skip(mode !== 'stack', 'the mock client has no separate accounts')
  const { email, token } = await apiSignUp('Casey Existing', `existing-${uniqueId()}@example.com`)
  const page = await openTeam(team)
  await page.getByRole('button', { name: 'Invite people' }).click()
  const formDialog = page.getByRole('dialog', { name: 'Invite a member' })
  await formDialog.getByLabel('Email address').fill(email)
  await formDialog.getByRole('button', { name: /^(Send invitation|Create invite link)$/ }).click()
  const resultDialog = page.getByRole('dialog')
  await expect(resultDialog.getByLabel('Link')).toBeVisible()
  await resultDialog.getByRole('button', { name: 'Done' }).click()
  await expect(resultDialog).toBeHidden()
  await expect(page.getByRole('list', { name: 'Invitations' }).getByText(email)).toBeVisible()
  await expect(memberRow(page, email)).toHaveCount(0)
  await expect(memberRows(page)).toHaveCount(3)

  const listed = await apiWorkspaceAction(token, { action: 'list-workspaces' })
  expect(listed.workspaces).toEqual([])
})
