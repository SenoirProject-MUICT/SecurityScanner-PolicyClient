import type { Page } from '@playwright/test'
import type { Role, StackPerson, StackTeam } from './fixtures'
import { uniqueId } from './fixtures'
import { api, type Result } from './stack'

const password = 'verify-password-123'

function ok<T>(result: Result<T>, what: string): T {
  if (result.status >= 300) throw new Error(`${what} failed: ${result.status} ${JSON.stringify(result.body)}`)
  return result.body
}

async function signUp(role: Role): Promise<StackPerson & { session: unknown }> {
  const email = `e2e-${role}-${uniqueId()}@example.com`
  const body = ok(await api('POST', '/auth/sign-up', undefined, { name: `E2E ${role} ${uniqueId()}`, email, password }), 'sign-up')
  return { email, id: body.user.id, token: body.session.accessToken, session: body.session }
}

/** Puts an API session into the browser, as the login form would. */
async function signIn(page: Page, session: unknown) {
  await page.goto('/login')
  await page.evaluate((value) => localStorage.setItem('policy-desk.api-auth.v1', JSON.stringify(value)), session)
}

export async function createStackTeam(adminPage: Page, newPage: () => Promise<Page>): Promise<StackTeam> {
  const [admin, member] = await Promise.all([signUp('admin'), signUp('member')])
  const action = async (token: string, body: Record<string, unknown>) => ok(await api('POST', '/workspace-members', token, body), String(body.action))
  const workspaceId: string = (await action(admin.token, { action: 'create-workspace', name: `E2E ${uniqueId()}` })).workspace.workspaceId
  const { joinCode } = await action(admin.token, { action: 'create-join-code', workspaceId, expiresInDays: 1 })
  await action(member.token, { action: 'join-workspace', code: joinCode.code })

  const query = `?workspace_id=${workspaceId}`
  const pages: Partial<Record<Role, Page>> = {}
  const people = { admin, member }

  return {
    workspaceId,
    people,
    async as(role) {
      if (!pages[role]) {
        const page = role === 'admin' ? adminPage : await newPage()
        await signIn(page, people[role].session)
        pages[role] = page
      }
      return pages[role]
    },
    async setReview(enabled) {
      ok(await api('PUT', `/workspace-settings${query}`, admin.token, { policyReviewEnabled: enabled }), 'set review')
    },
    async createPolicy(role, name, save = 'publish') {
      return ok(await api('POST', `/policies${query}`, people[role].token, { name, status: save === 'draft' ? 'draft' : 'pending' }), 'create policy').id
    },
    async reject(policyId, reason) {
      ok(await api('POST', `/policies/${policyId}/reject${query}`, admin.token, { note: reason }), 'reject')
    },
    async promoteMember() {
      const { members } = await action(admin.token, { action: 'list-members', workspaceId })
      const row = members.find((item: { user_id: string }) => item.user_id === member.id)
      await action(admin.token, { action: 'set-role', workspaceId, memberId: row.id, role: 'admin' })
    },
    async policy(name) {
      const policies = ok(await api('GET', `/policies${query}`, admin.token), 'list policies')
      return policies.find((item: { name: string }) => item.name === name)
    },
    async history(policyId) {
      const events = ok(await api('GET', `/policies/${policyId}/history${query}`, admin.token), 'history')
      return events.map((event: { action: string }) => event.action).reverse()
    },
  }
}
