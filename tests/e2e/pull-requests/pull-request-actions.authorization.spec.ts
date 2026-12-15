import { action, authorizeGithub, control, expect, githubLogin, openPull, test } from '../support/fake-github'
import { uniqueId, type StackTeam } from '../support/fixtures'
import { api, sql } from '../support/stack'

const links = (userId: string) => sql(`select count(*) from public.github_user_links where user_id = '${userId}';`)

test.describe("Acting under the person's own GitHub account", () => {
  test.skip(({ mode }) => mode !== 'stack', 'needs the API and the fake GitHub')

  test('asks to authorize first, and the API refuses to act until then @smoke', async ({ admin, team, github }) => {
    const { people, workspaceId } = team as StackTeam
    await openPull(admin, github.path(7))

    await expect(admin.getByRole('button', { name: 'Authorize GitHub' })).toBeVisible()
    await expect(action(admin, 'Merge…')).toHaveCount(0)
    const refused = await api('POST', `/review-requests/${github.requestId(7)}/close?workspace_id=${workspaceId}`, people.admin.token)

    expect(refused.status).toBe(403)
    expect(await github.writes()).toEqual([])
    expect((await control<{ botWrites: number }>('state')).botWrites).toBe(0)
  })

  test('stores the authorization encrypted and removes the one-time code from the address @regression', async ({ admin, team, github }) => {
    const { people } = team as StackTeam
    await openPull(admin, github.path(7))

    await authorizeGithub(admin)

    await expect(admin).not.toHaveURL(/github_link/)
    expect(sql(`select access_token like 'ghu_%', refresh_token like 'ghr_%' from public.github_user_links where user_id = '${people.admin.id}';`)).toBe('f|f')
    await admin.getByRole('button', { name: 'Stop using this account' }).click()
    await expect(admin.getByRole('button', { name: 'Authorize GitHub' })).toBeVisible()
    expect(links(people.admin.id)).toBe('0')
  })

  test('shows the linked account although the page asked for the status before linking finished @regression', async ({ admin, github }) => {
    await openPull(admin, github.path(7))
    // Force the slow order: GitHub's return page reads the status, then links, and the old answer arrives last.
    let statusRead!: () => void
    let linked!: () => void
    const read = new Promise<void>((resolve) => { statusRead = resolve })
    const link = new Promise<void>((resolve) => { linked = resolve })
    let held = false
    await admin.route(/\/review-requests\/[^/]+\/status/, async (route) => {
      if (held) return route.continue()
      held = true
      const response = await route.fetch()
      statusRead()
      await link
      // The page may have given up on this request already, which is the point.
      await route.fulfill({ response }).catch(() => {})
    })
    await admin.route(/\/integrations\/github\/user$/, async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await read
      const response = await route.fetch()
      await route.fulfill({ response })
      linked()
    })

    await admin.getByRole('button', { name: 'Authorize GitHub' }).click()
    await admin.getByRole('button', { name: 'Authorize Policy Desk' }).click()

    await expect(admin.locator('#merge-pull-request')).toBeVisible()
  })

  test('a security admin who is not the owner can act with their own account @regression', async ({ team, github }) => {
    await team.promoteMember()
    const member = await team.as('member')
    await openPull(member, github.path(7))
    await authorizeGithub(member)

    await action(member, 'Close pull request').click()
    await member.getByRole('alertdialog').getByRole('button', { name: 'Close pull request' }).click()

    await expect(member.locator('#reopen-pull-request')).toBeVisible()
    expect(await github.writes()).toHaveLength(1)
  })

  test('a reviewer is refused by the API before GitHub is asked @regression', async ({ team, github }) => {
    const { workspaceId, people } = team as StackTeam
    const member = await team.as('member')
    await openPull(member, github.path(7))

    const refused = await api('POST', `/review-requests/${github.requestId(7)}/close?workspace_id=${workspaceId}`, people.member.token)
    expect(refused.status).toBe(403)
    expect(await github.writes()).toEqual([])
  })

  test('someone outside the workspace can neither read nor act @regression', async ({ team, github }) => {
    const { workspaceId } = team as StackTeam
    const stranger = await api('POST', '/auth/sign-up', undefined, { name: `Outsider ${uniqueId()}`, email: `outsider-${uniqueId()}@example.com`, password: 'verify-password-123' })
    const token: string = stranger.body.session.accessToken
    const route = `/review-requests/${github.requestId(7)}`

    for (const [method, path] of [['GET', 'status'], ['POST', 'close'], ['POST', 'reopen']] as const) {
      expect((await api(method, `${route}/${path}?workspace_id=${workspaceId}`, token)).status, `${method} ${path}`).toBe(403)
    }
    expect(await github.writes()).toEqual([])
  })

  test("one person's approval cannot be attached to another person's sign-in @regression", async ({ admin, team, github }) => {
    const { people } = team as StackTeam
    // The admin approves on GitHub, but their app never finishes; the member opens that same return link.
    let approval: { code: string; state: string } | undefined
    await admin.route(/\/integrations\/github\/user$/, (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      approval = route.request().postDataJSON()
      return route.abort()
    })
    await openPull(admin, github.path(7))
    await admin.getByRole('button', { name: 'Authorize GitHub' }).click()
    await admin.getByRole('button', { name: 'Authorize Policy Desk' }).click()
    await expect.poll(() => approval).toBeTruthy()

    // A reviewer never acts on pull requests, so the other sign-in is a Security admin.
    const member = await team.as('security_admin')
    await member.goto(`${github.path(7)}?${new URLSearchParams({ github_link_code: approval!.code, github_link_state: approval!.state })}`)

    await expect(member.getByText('This GitHub approval was started by a different Policy Desk sign-in.')).toBeVisible()
    await expect(member.getByRole('button', { name: 'Authorize GitHub' })).toBeVisible()
    expect([links(people.admin.id), links(people.security_admin.id)]).toEqual(['0', '0'])
  })

  test('renews a short-lived token, and asks again once GitHub revokes it @regression', async ({ admin, github }) => {
    const issued = async () => (await control<{ tokensIssued: number }>('state')).tokensIssued
    await openPull(admin, github.path(7))
    await control('settings', { tokenLifetime: 30 })
    try {
      await authorizeGithub(admin)
      const before = await issued()
      await admin.reload()
      await expect(admin.getByText(`@${githubLogin}`).first()).toBeVisible()
      expect(await issued()).toBeGreaterThan(before)
    } finally {
      await control('settings', { tokenLifetime: 28800 })
    }

    await admin.reload()
    await expect(admin.getByText(`@${githubLogin}`).first()).toBeVisible()
    await github.revokeAuthorization()
    await admin.reload()

    await expect(admin.getByRole('button', { name: 'Authorize GitHub' })).toBeVisible()
  })
})
