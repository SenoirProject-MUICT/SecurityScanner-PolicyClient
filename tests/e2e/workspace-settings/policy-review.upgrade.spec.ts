import { readFileSync } from 'node:fs'
import path from 'node:path'
import { heading, openPolicy } from '../support/app'
import { root } from '../support/env'
import { expect, test, uniqueId } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { sql } from '../support/stack'

test.describe('existing database', () => {
  test.skip(({ mode }) => mode !== 'stack', 'needs the real database')

  test('the migration returns unapproved policies to draft and leaves the rest @regression', async () => {
    const migration = readFileSync(path.join(root, 'apps/backend/supabase/migrations/20261025000000_optional_policy_review.sql'), 'utf8')
    const workspaceId = `00000000-0000-4000-8000-0000${uniqueId()}`
    // Rebuild the pre-upgrade state, apply the migration to it, then roll everything back.
    const rows = sql(`
      begin;
      alter table public.policies disable trigger enforce_policy_review_state;
      -- Other tests share this database. History kinds added after this upgrade did not exist yet.
      delete from public.policy_approval_events
        where action not in ('submitted','approved','rejected','reopened','deactivated','reactivated','published','returned_to_draft');
      insert into public.workspaces (id, name) values ('${workspaceId}', 'Before upgrade');
      insert into public.policies (workspace_id, name, status)
        select '${workspaceId}', s, s from unnest(array['draft','pending','active','inactive','rejected']) s;
      ${migration}
      select policy.name, policy.status, coalesce(event.action, '')
      from public.policies policy left join public.policy_approval_events event on event.policy_id = policy.id
      where policy.workspace_id = '${workspaceId}' order by policy.name;
      rollback;
    `)
    expect(rows.split('\n')).toEqual([
      'active|active|',
      'draft|draft|',
      'inactive|inactive|',
      'pending|draft|returned_to_draft',
      'rejected|draft|returned_to_draft',
    ])
  })
})

test.describe('data saved by an earlier mock client', () => {
  test.skip(({ mode }) => mode !== 'mock', 'only mock mode stores data in the browser')

  test('a policy still waiting for review opens as a draft @regression', async ({ team }) => {
    const page = await team.as('admin')
    const id = await team.createPolicy('security_admin', 'Left waiting')
    await page.evaluate((key) => {
      const policies = JSON.parse(localStorage.getItem(key)!)
      localStorage.setItem(key, JSON.stringify(policies.map((policy: object) => ({ ...policy, status: 'pending' }))))
    }, mockKeys.policies)
    await openPolicy(page, team, id)
    await expect(heading(page, 'Draft: not published')).toBeVisible()
    await expect.poll(async () => (await team.policy('Left waiting'))?.status).toBe('draft')
  })
})
