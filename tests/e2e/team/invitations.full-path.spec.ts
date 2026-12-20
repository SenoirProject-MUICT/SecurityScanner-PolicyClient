import { test } from '../support/fixtures'
import { expect } from '../support/fixtures'
import { apiSignUp, signIn } from '../support/stack-team'
import { uniqueId } from '../support/fixtures'

test.describe.configure({ timeout: 120_000 })

test('from an admin invitation through acceptance to workspace access @smoke', async ({ team, mode, browser, baseURL, viewport }) => {
  test.skip(mode !== 'stack', 'The full path runs against the real API.')
  const admin = await team.as('admin')
  const invitee = {
    name: `E2E invitee ${uniqueId()}`,
    email: `e2e-invited-${uniqueId()}@example.com`,
    password: 'verify-password-123',
  }
  const account = await apiSignUp(invitee.name, invitee.email, invitee.password)

  await admin.goto(`/${team.workspaceId}/workspace-management?section=members`)
  await admin.getByRole('button', { name: 'Invite people' }).click()
  const dialog = admin.getByRole('dialog', { name: /Invite a member/ })
  await dialog.getByLabel('Email address').fill(invitee.email)
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  await expect(dialog).toBeHidden()
  await expect(admin.getByRole('list', { name: 'Workspace members' }).getByText(invitee.email)).toBeVisible()

  const context = await browser.newContext({ baseURL, viewport })
  try {
    const inviteePage = await context.newPage()
    await signIn(inviteePage, account.session)
    await inviteePage.goto('/')
    await expect(inviteePage.getByRole('heading', { name: 'Set up your workspace' })).toBeVisible()

    const section = inviteePage.getByRole('region', { name: 'Pending invitations' })
    const accept = section.getByRole('button', { name: /^Accept invitation to / })
    await expect(accept).toBeVisible()
    await accept.click()

    await expect(inviteePage).toHaveURL(new RegExp(`/${team.workspaceId}$`))
    // Access means the new reviewer can read the workspace's policies; the Team page is the owner's.
    await inviteePage.goto(`/${team.workspaceId}/policies`)
    await expect(inviteePage.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()
  } finally {
    await context.close()
  }
})
