import type { Page } from '@playwright/test'
import { uniqueId, type Mode } from './fixtures'
import { mockKeys } from './mock-team'
import { api } from './stack'
import { apiSignUp, apiWorkspaceAction, signIn } from './stack-team'

export const invitePassword = 'verify-password-123'

export type InvitePerson = { name: string; email: string; password: string }

export type SeededInvite = {
  inviteId: string
  workspaceId: string
  workspaceName: string
  invitedBy: string
  invitedAt: string
}

type InviteOptions = {
  person?: Partial<InvitePerson>
  workspaceName?: string
  invitedBy?: string
  invitedAt?: string
  /** Gives the invitee an active workspace of their own, so the picker and sidebar are shown. */
  ownWorkspace?: boolean
}

export type InviteSession = {
  person: InvitePerson
  invite: SeededInvite
  ownWorkspaceId: string
  /** Removes the invitation as an admin would from the Team page. */
  cancelInvite: () => Promise<void>
  /** Accepts the invitation outside this page, as an admin or a second tab would. */
  acceptElsewhere: () => Promise<void>
}

/** The same hash the mock client uses for user ids. */
const mockHash = (value: string) => {
  let hash = 2166136261
  for (const character of value) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)
  return (hash >>> 0).toString(36)
}

/**
 * Signs in a person whose account has one pending invitation, seeded behind the UI in either data
 * mode. The page opens on the setup screen, or in the person's own workspace when asked.
 */
export async function openInvites(page: Page, mode: Mode, options: InviteOptions = {}): Promise<InviteSession> {
  const person: InvitePerson = {
    name: 'Sam Invitee',
    email: `e2e-invitee-${uniqueId()}@example.com`,
    password: invitePassword,
    ...options.person,
  }
  const workspaceName = options.workspaceName ?? `Invited ${uniqueId()}`
  const invitedBy = options.invitedBy ?? 'Alex Admin'
  const invitedAt = options.invitedAt ?? new Date(Date.now() - 2 * 86_400_000).toISOString()

  if (mode === 'mock') {
    const userId = `mock-${mockHash(person.email)}`
    const ownWorkspaceId = options.ownWorkspace ? `mock-workspace-${uniqueId()}` : ''
    const invite: SeededInvite = { inviteId: `mock-membership-${uniqueId()}`, workspaceId: `mock-workspace-${uniqueId()}`, workspaceName, invitedBy, invitedAt }
    await page.goto('/login')
    await page.evaluate(({ keys, seed }) => {
      const data = { workspaces: [...seed.workspaces], members: [...seed.members], joinCodes: [] }
      localStorage.setItem(keys.auth, JSON.stringify(seed.user))
      localStorage.setItem(keys.workspaces, JSON.stringify(data))
      localStorage.setItem(keys.policies, '[]')
    }, {
      keys: mockKeys,
      seed: {
        user: { id: userId, name: person.name, email: person.email },
        workspaces: [
          ...(options.ownWorkspace ? [{ id: ownWorkspaceId, name: `${person.name} home`, createdAt: new Date().toISOString() }] : []),
          { id: invite.workspaceId, name: workspaceName, createdAt: invitedAt },
        ],
        members: [
          ...(options.ownWorkspace ? [{ id: `mock-membership-${uniqueId()}`, workspaceId: ownWorkspaceId, userId, email: person.email, name: person.name, role: 'owner', status: 'active', isDefault: true, createdAt: new Date().toISOString() }] : []),
          { id: invite.inviteId, workspaceId: invite.workspaceId, userId, email: person.email, name: person.name, role: 'reviewer', status: 'invited', isDefault: false, createdAt: invitedAt, invitedBy },
        ],
      },
    })
    await page.goto(options.ownWorkspace ? `/${ownWorkspaceId}` : '/')
    return {
      person,
      invite,
      ownWorkspaceId,
      async cancelInvite() {
        await page.evaluate(({ keys, inviteId }) => {
          const data = JSON.parse(localStorage.getItem(keys.workspaces) ?? '{"workspaces":[],"members":[],"joinCodes":[]}')
          data.members = data.members.filter((member: { id: string }) => member.id !== inviteId)
          localStorage.setItem(keys.workspaces, JSON.stringify(data))
        }, { keys: mockKeys, inviteId: invite.inviteId })
      },
      async acceptElsewhere() {
        await page.evaluate(({ keys, inviteId }) => {
          const data = JSON.parse(localStorage.getItem(keys.workspaces) ?? '{"workspaces":[],"members":[],"joinCodes":[]}')
          const member = data.members.find((item: { id: string }) => item.id === inviteId)
          if (!member) throw new Error('The seeded invitation is gone.')
          member.status = 'active'
          localStorage.setItem(keys.workspaces, JSON.stringify(data))
        }, { keys: mockKeys, inviteId: invite.inviteId })
      },
    }
  }

  const invitee = await apiSignUp(person.name, person.email, person.password)
  const adminName = `Invite Admin ${uniqueId()}`
  const admin = await apiSignUp(adminName, `e2e-inviter-${uniqueId()}@example.com`, invitePassword)
  let ownWorkspaceId = ''
  if (options.ownWorkspace) {
    ownWorkspaceId = (await apiWorkspaceAction(invitee.token, { action: 'create-workspace', name: `${person.name} home` })).workspace.workspaceId
  }
  const workspaceId: string = (await apiWorkspaceAction(admin.token, { action: 'create-workspace', name: workspaceName })).workspace.workspaceId
  // Fixture for the legacy inbox UI only. The real inbox is empty after the link cutover.
  // invitations.full-path exercises the actual stack with no intercepted requests.
  const path = `/workspaces/${workspaceId}/email-invites`
  const issued = await api('POST', path, admin.token, { email: person.email, delivery: 'copy' })
  if (issued.status !== 201) throw new Error(`Invite failed: ${issued.status}`)
  const token = new URLSearchParams(new URL(issued.body.inviteUrl).hash.slice(1)).get('token')
  const invite: SeededInvite = { inviteId: issued.body.invite.id, workspaceId, workspaceName, invitedBy: adminName, invitedAt: issued.body.invite.createdAt }
  let state: 'pending' | 'accepted' | 'cancelled' = 'pending'
  async function cancelInvite() {
    const result = await api('DELETE', `${path}/${invite.inviteId}`, admin.token)
    if (result.status !== 204) throw new Error(`Cancel failed: ${result.status}`)
    state = 'cancelled'
  }
  async function acceptElsewhere() {
    const result = await api('POST', '/auth/email-invites/accept', invitee.token, { token })
    if (result.status !== 200) throw new Error(`Accept failed: ${result.status}`)
    state = 'accepted'
  }
  await page.route('**/workspace-members', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const body = route.request().postDataJSON()
    if (body.action === 'list-invites') return route.fulfill({ json: { invites: state === 'pending' ? [invite] : [] } })
    if (body.inviteId !== invite.inviteId) return route.fallback()
    if (state === 'accepted') return route.fulfill({ status: 409, json: { detail: 'You already belong to this workspace.' } })
    if (state === 'cancelled') return route.fulfill({ status: 404, json: { detail: 'This invitation is no longer available. Ask for a new one.' } })
    if (body.action === 'accept-invite') await acceptElsewhere()
    else if (body.action === 'decline-invite') await cancelInvite()
    else return route.fallback()
    return route.fulfill({ json: { success: true, workspaceId } })
  })

  await signIn(page, invitee.session)
  await page.goto(options.ownWorkspace ? `/${ownWorkspaceId}` : '/')
  return { person, invite, ownWorkspaceId, cancelInvite, acceptElsewhere }
}
