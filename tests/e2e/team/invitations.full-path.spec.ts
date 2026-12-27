import { api } from '../support/stack'
import { test, type StackTeam } from '../support/fixtures'
import { expect } from '../support/fixtures'
import { apiSignUp, signIn } from '../support/stack-team'
import { uniqueId } from '../support/fixtures'

test.describe.configure({ timeout: 120_000 })

test('from an admin invitation through acceptance to workspace access @smoke', async ({ team, mode, browser, baseURL, viewport }) => {
  test.skip(mode !== 'stack', 'The full path runs against the real API.')
  const admin = (team as StackTeam).people.admin
  const invitee = {
    name: `E2E invitee ${uniqueId()}`,
    email: `e2e-invited-${uniqueId()}@example.com`,
    password: 'verify-password-123',
  }
  const account = await apiSignUp(invitee.name, invitee.email, invitee.password)

  const path = `/workspaces/${team.workspaceId}/email-invites`
  const issued = await api('POST', path, admin.token, { email: invitee.email, delivery: 'copy' })
  expect(issued.status).toBe(201)
  const token = new URLSearchParams(new URL(issued.body.inviteUrl).hash.slice(1)).get('token')
  const inspect = await api('POST', '/auth/email-invites/inspect', undefined, { token })
  expect(inspect.status).toBe(200)
  expect(inspect.body.role).toBe('reviewer')

  const context = await browser.newContext({ baseURL, viewport })
  try {
    const inviteePage = await context.newPage()
    await signIn(inviteePage, account.session)
    await inviteePage.goto('/')
    await expect(inviteePage.getByRole('heading', { name: 'Set up your workspace' })).toBeVisible()

    await expect(inviteePage.getByRole('region', { name: 'Pending invitations' })).toHaveCount(0)
    const accepted = await api('POST', '/auth/email-invites/accept', account.token, { token })
    expect(accepted.status).toBe(200)
    expect(accepted.body.workspaceId).toBe(team.workspaceId)
    await inviteePage.reload()
    await expect(inviteePage.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
    await inviteePage.getByRole('button', { name: inspect.body.workspaceName, exact: true }).click()

    await expect(inviteePage).toHaveURL(new RegExp(`/${team.workspaceId}$`))
    // Access means the new reviewer can read the workspace's policies; the Team page is the owner's.
    await inviteePage.goto(`/${team.workspaceId}/policies`)
    await expect(inviteePage.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()
  } finally {
    await context.close()
  }
})
