import { test } from '../support/fixtures'
import { expect } from '../support/fixtures'
import { openInvites } from '../support/invitations'
import { heading } from '../support/onboarding'

test.describe.configure({ timeout: 120_000 })

test('declining asks first, names the workspace, and needs a new invitation later @smoke', async ({ page, mode }) => {
  const session = await openInvites(page, mode)
  const section = page.getByRole('region', { name: 'Pending invitations' })
  await expect(section).toBeVisible()

  await section.getByRole('button', { name: `Decline invitation to ${session.invite.workspaceName}` }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText(session.invite.workspaceName)
  await expect(dialog).toContainText('new invitation')
  await dialog.getByRole('button', { name: 'Keep invitation' }).click()
  await expect(dialog).toBeHidden()
  await expect(section.getByText(session.invite.workspaceName, { exact: true })).toBeVisible()

  await section.getByRole('button', { name: `Decline invitation to ${session.invite.workspaceName}` }).click()
  await dialog.getByRole('button', { name: 'Decline invitation' }).click()
  await expect(page.getByText('Invitation declined', { exact: true }).first()).toBeVisible()
  await expect(section.getByRole('button', { name: `Decline invitation to ${session.invite.workspaceName}` })).toHaveCount(0)
  await expect(heading(page, 'Set up your workspace')).toBeVisible()
})

test('an invitation cancelled meanwhile shows a clear message and refreshes the list @regression', async ({ page, mode }) => {
  const session = await openInvites(page, mode)
  const section = page.getByRole('region', { name: 'Pending invitations' })
  await expect(section.getByText(session.invite.workspaceName, { exact: true })).toBeVisible()

  await session.cancelInvite()
  await section.getByRole('button', { name: `Accept invitation to ${session.invite.workspaceName}` }).click()

  await expect(section.getByRole('alert')).toContainText('This invitation is no longer available. Ask for a new one.')
  await expect(section.getByRole('button', { name: `Accept invitation to ${session.invite.workspaceName}` })).toHaveCount(0)
  await expect(heading(page, 'Set up your workspace')).toBeVisible()
})
