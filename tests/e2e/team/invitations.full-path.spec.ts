import { expect, test, type StackTeam } from '../support/fixtures'
import { apiSignUp, signIn } from '../support/stack-team'
import { uniqueId } from '../support/fixtures'

test.describe.configure({ timeout: 120_000 })

test('from an owner invitation link through acceptance to workspace access @smoke', async ({ team, mode, browser, baseURL, viewport }) => {
  test.skip(mode !== 'stack', 'The full path runs against the real API.')
  const adminPage = await team.as('admin')
  const invitee = {
    name: `E2E invitee ${uniqueId()}`,
    email: `e2e-invited-${uniqueId()}@example.com`,
    password: 'verify-password-123',
  }
  const account = await apiSignUp(invitee.name, invitee.email, invitee.password)

  await adminPage.goto(`/${team.workspaceId}/workspace-management?section=members`)
  await adminPage.getByRole('button', { name: 'Invite people' }).click()
  const formDialog = adminPage.getByRole('dialog', { name: 'Invite a member' })
  await formDialog.getByLabel('Email address').fill(invitee.email)
  await formDialog.getByRole('button', { name: /^(Send invitation|Create invite link)$/ }).click()

  const resultDialog = adminPage.getByRole('dialog')
  const linkInput = resultDialog.getByLabel('Link')
  await expect(linkInput).toBeVisible()
  const inviteUrl = await linkInput.inputValue()
  expect(inviteUrl).toContain('/invite#token=')
  await resultDialog.getByRole('button', { name: 'Done' }).click()
  await expect(resultDialog).toBeHidden()
  await expect(adminPage.getByRole('list', { name: 'Invitations' }).getByText(invitee.email)).toBeVisible()

  const context = await browser.newContext({ baseURL, viewport })
  try {
    const inviteePage = await context.newPage()
    await signIn(inviteePage, account.session)
    await inviteePage.goto(inviteUrl)

    // Token is stripped from the address bar immediately, and opening never joins by itself.
    await expect(inviteePage).toHaveURL(/\/invite$/)
    await expect(inviteePage.getByRole('heading', { name: /^Join .+\?$/ })).toBeVisible()
    await inviteePage.getByRole('button', { name: 'Accept invitation' }).click()

    await expect(inviteePage).toHaveURL(new RegExp(`/${team.workspaceId}$`))
    await inviteePage.goto(`/${team.workspaceId}/policies`)
    await expect(inviteePage.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()
  } finally {
    await context.close()
  }
  // Suppress unused variable warning for type helper.
  void (team as StackTeam)
})
