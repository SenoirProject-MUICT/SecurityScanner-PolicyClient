import type { Page } from '@playwright/test'
import { personaOf, type Persona, type Role, type StackPerson, type StackTeam } from './fixtures'
import { uniqueId } from './fixtures'
import { api, type Result } from './stack'

const password = 'verify-password-123'

function ok<T>(result: Result<T>, what: string): T {
  if (result.status >= 300) throw new Error(`${what} failed: ${result.status} ${JSON.stringify(result.body)}`)
  return result.body
}

/** Creates an account through the API and returns it with its session. */
export async function apiSignUp(name: string, email: string, secret = password): Promise<StackPerson & { session: unknown }> {
  const body = ok(await api('POST', '/auth/sign-up', undefined, { name, email, password: secret }), 'sign-up')
  return { email, id: body.user.id, token: body.session.accessToken, session: body.session }
}

/** A "workspace-members" call that must succeed. */
export async function apiWorkspaceAction(token: string, body: Record<string, unknown>) {
  return ok(await api('POST', '/workspace-members', token, body), String(body.action))
}

const signUp = (role: Role) => apiSignUp(`E2E ${role} ${uniqueId()}`, `e2e-${role}-${uniqueId()}@example.com`)

/** Puts an API session into the browser, as the login form would. */
export async function signIn(page: Page, session: unknown) {
  await page.goto('/login')
  await page.evaluate((value) => localStorage.setItem('policy-desk.api-auth.v1', JSON.stringify(value)), session)
}

export async function createStackTeam(adminPage: Page, newPage: () => Promise<Page>): Promise<StackTeam> {
  const [admin, member, securityAdmin] = await Promise.all([signUp('admin'), signUp('member'), signUp('security_admin')])
  const action = apiWorkspaceAction
  const workspaceId: string = (await action(admin.token, { action: 'create-workspace', name: `E2E ${uniqueId()}` })).workspace.workspaceId
  const { joinCode } = await action(admin.token, { action: 'create-join-code', workspaceId, expiresInDays: 1 })
  // Invitations and join codes make reviewers; the owner then promotes one of them.
  await action(member.token, { action: 'join-workspace', code: joinCode.code })
  await action(securityAdmin.token, { action: 'join-workspace', code: joinCode.code })
  const { members } = await action(admin.token, { action: 'list-members', workspaceId })
  const row = members.find((item: { user_id: string }) => item.user_id === securityAdmin.id)
  await action(admin.token, { action: 'set-role', workspaceId, memberId: row.id, role: 'security_admin' })

  const query = `?workspace_id=${workspaceId}`
  const pages: Partial<Record<Role, Page>> = {}
  const people = { admin, member, security_admin: securityAdmin }

  return {
    workspaceId,
    people,
    async as(persona) {
      const role = personaOf(persona)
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
    async createPolicy(persona, name, save = 'publish') {
      return ok(await api('POST', `/policies${query}`, people[personaOf(persona)].token, { name, status: save === 'draft' ? 'draft' : 'pending' }), 'create policy').id
    },
    async reject(policyId, reason) {
      const policies = ok(await api('GET', `/policies${query}`, admin.token), 'list policies')
      const current = policies.find((item: { id: string; version: number }) => item.id === policyId)
      ok(await api('POST', `/policies/${policyId}/reject${query}`, admin.token, { note: reason, expectedVersion: current?.version ?? 1 }), 'reject')
    },
    async promoteMember() {
      const { members } = await action(admin.token, { action: 'list-members', workspaceId })
      const row = members.find((item: { user_id: string }) => item.user_id === member.id)
      await action(admin.token, { action: 'set-role', workspaceId, memberId: row.id, role: 'security_admin' })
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
