import type { Page } from '@playwright/test'
import { personaOf, type Persona, type Team } from './fixtures'
import { uniqueId } from './fixtures'

// The mock client keeps everything in localStorage; these mirror its keys and shapes.
export const mockKeys = {
  auth: 'policy-desk.mock-auth.v1',
  workspaces: 'policy-desk.mock-workspaces.v1',
  policies: 'policy-desk.policies.v2',
  history: 'policy-desk.approval-history.v1',
  versions: 'policy-desk.policy-versions.v1',
}

export async function createMockTeam(page: Page): Promise<Team> {
  const workspaceId = `mock-workspace-${uniqueId()}`
  const now = new Date().toISOString()
  const users = {
    admin: { id: 'mock-e2e-admin', name: 'Alex Admin', email: 'alex@example.com' },
    member: { id: 'mock-e2e-member', name: 'Sam Member', email: 'sam@example.com' },
    security_admin: { id: 'mock-e2e-secadmin', name: 'Riley Secadmin', email: 'riley@example.com' },
  }
  const members = ([['admin', 'owner'], ['security_admin', 'security_admin'], ['member', 'reviewer']] as const).map(([key, role]) => ({ id: `membership-${role}`, workspaceId, userId: users[key].id, email: users[key].email, name: users[key].name, role, status: 'active', isDefault: true, createdAt: now }))

  await page.goto('/login')
  await page.evaluate(({ mockKeys, workspaces }) => {
    localStorage.setItem(mockKeys.workspaces, JSON.stringify(workspaces))
    localStorage.setItem(mockKeys.policies, '[]')
  }, { mockKeys, workspaces: { workspaces: [{ id: workspaceId, name: 'E2E workspace', createdAt: now }], members, joinCodes: [] } })

  const read = <T>(key: string) => page.evaluate((name) => JSON.parse(localStorage.getItem(name) ?? '[]'), key) as Promise<T>
  const write = (key: string, value: unknown) => page.evaluate(([name, json]) => localStorage.setItem(name, json), [key, JSON.stringify(value)] as const)
  const signIn = (persona: Persona) => write(mockKeys.auth, users[personaOf(persona)])
  const reviewEnabled = async () => (await read<{ workspaces: { policyReviewEnabled?: boolean }[] }>(mockKeys.workspaces)).workspaces[0].policyReviewEnabled === true
  const addEvent = async (policyId: string, action: string, note = '') => {
    const events = await read<object[]>(mockKeys.history)
    await write(mockKeys.history, [{ id: uniqueId(), workspaceId, policyId, policyName: '', policyVersion: 1, action, actorId: users.admin.id, actorName: users.admin.name, note, selfApproved: false, occurredAt: new Date().toISOString() }, ...events])
  }

  return {
    workspaceId,
    async as(persona) { await signIn(persona); return page },
    async setReview(enabled) {
      const data = await read<{ workspaces: { policyReviewEnabled?: boolean }[] }>(mockKeys.workspaces)
      data.workspaces[0].policyReviewEnabled = enabled
      await write(mockKeys.workspaces, data)
    },
    async createPolicy(persona, name, save = 'publish') {
      const id = `policy-${uniqueId()}`
      const status = save === 'draft' ? 'draft' : (await reviewEnabled()) ? 'pending' : 'active'
      const submitted = status === 'pending'
      const author = users[personaOf(persona)]
      const policy = { id, workspaceId, name, description: '', labels: [], status, effectiveFrom: null, effectiveUntil: null, ownerId: author.id, createdBy: author.name, createdAt: now, updatedAt: now, version: 1, submittedBy: submitted ? author.id : null, submittedAt: submitted ? now : null }
      await write(mockKeys.policies, [policy, ...(await read<object[]>(mockKeys.policies))])
      if (submitted) await addEvent(id, 'submitted')
      return id
    },
    async reject(policyId, reason) {
      const policies = await read<{ id: string; status: string }[]>(mockKeys.policies)
      await write(mockKeys.policies, policies.map((item) => item.id === policyId ? { ...item, status: 'rejected' } : item))
      await addEvent(policyId, 'rejected', reason)
    },
    async promoteMember() {
      const data = await read<{ members: { userId: string; role: string }[] }>(mockKeys.workspaces)
      data.members.find((item) => item.userId === users.member.id)!.role = 'security_admin'
      await write(mockKeys.workspaces, data)
    },
    async policy(name) {
      return (await read<{ id: string; name: string; status: never; version: number }[]>(mockKeys.policies)).find((item) => item.name === name)
    },
    async history(policyId) {
      return (await read<{ policyId: string; action: string }[]>(mockKeys.history)).filter((event) => event.policyId === policyId).map((event) => event.action).reverse()
    },
  }
}
