import { spawn } from 'node:child_process'
import { expect, test, type StackTeam } from '../support/fixtures'
import { api, dockerPsql, rest, sql } from '../support/stack'

test.skip(({ mode }) => mode !== 'stack', 'needs the real API and database')

const row = (policyId: string) => sql(`select status, version from public.policies where id = '${policyId}'`)

test.describe('the API follows the setting', () => {
  test('with review off it publishes whatever the client asks and refuses the workflow @smoke', async ({ team }) => {
    // The writing client is the owner; the reviewer may not ask for anything.
    const { people: { admin, member }, workspaceId } = team as StackTeam
    const query = `?workspace_id=${workspaceId}`
    const asked = await api('POST', `/policies${query}`, admin.token, { name: 'Asked for pending', status: 'pending' })
    expect(asked.body.status).toBe('active')
    const draft = await team.createPolicy('admin', 'Draft', 'draft')

    expect((await api('POST', `/policies/${draft}/submit${query}`, admin.token, {})).status).toBe(409)
    expect((await api('POST', `/policies/${draft}/approve${query}`, admin.token, { expectedVersion: 1 })).status).toBe(409)
    expect((await api('POST', `/policies/${draft}/reject${query}`, admin.token, { note: 'no', expectedVersion: 1 })).status).toBe(409)
    expect((await api('POST', `/policies/${draft}/approve${query}`, member.token, { expectedVersion: 1 })).status).toBe(403)
    expect((await api('PATCH', `/policies/${asked.body.id}/status${query}`, member.token, { status: 'inactive' })).status).toBe(403)
    expect((await api('PUT', `/policies/${asked.body.id}${query}`, admin.token, { name: 'Changed', status: 'draft', expectedVersion: 1 })).status).toBe(409)
    expect(row(draft)).toBe('draft|1')
    expect(row(asked.body.id)).toBe('active|1')
  })

  test('with review on, publishing directly is refused @regression', async ({ team }) => {
    const { people: { admin }, workspaceId } = team as StackTeam
    await team.setReview(true)
    const draft = await team.createPolicy('admin', 'Draft', 'draft')
    const query = `?workspace_id=${workspaceId}`
    expect((await api('POST', `/policies/${draft}/publish${query}`, admin.token)).status).toBe(409)
    const asked = await api('POST', `/policies${query}`, admin.token, { name: 'Asked for active', status: 'active' })
    expect(asked.body.status).toBe('pending')
  })
})

test.describe('the database cannot be written around the API', () => {
  test('direct inserts and updates are refused for members and admins @smoke', async ({ team }) => {
    const { people: { admin, member }, workspaceId } = team as StackTeam
    const draft = await team.createPolicy('admin', 'Draft', 'draft')
    for (const person of [member, admin]) {
      const insert = await rest('POST', 'policies', person.token, { workspace_id: workspaceId, owner_id: person.id, name: 'bypass', status: 'active' })
      expect(insert.status).toBe(403)
      expect((await rest('PATCH', `policies?id=eq.${draft}`, person.token, { status: 'active' })).status).toBe(403)
      expect((await rest('DELETE', `policies?id=eq.${draft}`, person.token)).status).toBe(403)
    }
    expect(row(draft)).toBe('draft|1')
    expect(sql(`select count(*) from public.policies where workspace_id = '${workspaceId}'`)).toBe('1')
  })

  test('a submission racing the switch to off is refused, leaving no pending policy @regression', async ({ team }) => {
    const { people: { admin }, workspaceId } = team as StackTeam
    await team.setReview(true)
    // Switch review off but hold the transaction open while a submission arrives.
    const holder = spawn('docker', dockerPsql(), { stdio: ['pipe', 'pipe', 'inherit'] })
    const locked = new Promise<void>((resolve) => holder.stdout.on('data', (chunk) => { if (String(chunk).includes('locked')) resolve() }))
    holder.stdin.write(`begin;\nupdate public.workspaces set policy_review_enabled = false where id = '${workspaceId}';\nselect 'locked';\n`)
    await locked

    const submission = api('POST', `/policies?workspace_id=${workspaceId}`, admin.token, { name: 'Racing', status: 'pending' })
    // The API has read "on" by the time its insert is waiting for our lock.
    await expect.poll(() => sql(`select count(*) from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%policies%'`)).not.toBe('0')
    holder.stdin.end('commit;\n')

    const result = await submission
    expect(result.status).toBe(409)
    expect(result.body.detail).toBe('Policy review is turned off for this workspace.')
    expect(sql(`select count(*) from public.policies where workspace_id = '${workspaceId}'`)).toBe('0')
  })
})

test.describe('other policy writes still work', () => {
  test('renaming a label updates the policies that use it @regression', async ({ team }) => {
    const { people: { admin, member }, workspaceId } = team as StackTeam
    const query = `?workspace_id=${workspaceId}`
    const label = await api('POST', `/labels${query}`, admin.token, { name: 'Before' })
    const policy = await api('POST', `/policies${query}`, admin.token, { name: 'Labelled', labels: ['Before'], status: 'draft' })
    expect((await api('PATCH', `/labels/${label.body.id}${query}`, member.token, { name: 'After' })).status).toBe(403)
    expect((await api('PATCH', `/labels/${label.body.id}${query}`, admin.token, { name: 'After' })).status).toBe(200)
    expect(sql(`select labels from public.policies where id = '${policy.body.id}'`)).toBe('{After}')
  })
})
