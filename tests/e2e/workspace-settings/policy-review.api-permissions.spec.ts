import { expect, test, type StackTeam } from '../support/fixtures'
import { api, rest, sql } from '../support/stack'

test.skip(({ mode }) => mode !== 'stack', 'needs the real API and database')

const enabled = (workspaceId: string) => sql(`select policy_review_enabled from public.workspaces where id = '${workspaceId}'`)

test.describe('only admins change the setting', () => {
  test('the API refuses a member and accepts an admin @smoke', async ({ team }) => {
    const { people, workspaceId } = team as StackTeam
    const route = `/workspace-settings?workspace_id=${workspaceId}`
    expect((await api('PUT', route, people.member.token, { policyReviewEnabled: true })).status).toBe(403)
    expect(enabled(workspaceId)).toBe('f')
    expect((await api('GET', route, people.member.token)).body).toMatchObject({ policyReviewEnabled: false, canManage: false })
    expect((await api('PUT', route, people.admin.token, { policyReviewEnabled: true })).status).toBe(200)
    expect(enabled(workspaceId)).toBe('t')
  })

  test('the database refuses direct writes with a user token, even an admin’s @regression', async ({ team }) => {
    const { people, workspaceId } = team as StackTeam
    for (const person of [people.member, people.admin]) {
      expect((await rest('PATCH', `workspaces?id=eq.${workspaceId}`, person.token, { policy_review_enabled: true })).status).toBe(403)
      const call = { p_workspace_id: workspaceId, p_enabled: true, p_actor_id: people.admin.id, p_actor_name: 'x' }
      expect((await rest('POST', 'rpc/set_workspace_policy_review', person.token, call)).status).toBe(403)
    }
    expect(enabled(workspaceId)).toBe('f')
  })
})
