import { failMockUpload, simulateMockLoading, simulateMockUpload } from '@/libs/mock-delay'
import type {
  CreatedWorkspaceJoinCode,
  EmailInvite,
  EmailInvitePage,
  EmailInviteServiceName,
  InviteEmailAvailability,
  WorkspaceJoinCode,
  WorkspaceMember,
  WorkspaceMemberService,
  WorkspaceRole,
} from './types'
import { WorkspaceAccessDeniedError } from './errors'
import { ApiError } from '@/libs/api/client'
import { getMockWorkspaceMfa } from '@/libs/two-step/mock'
import { INVITE_TOKEN_PATTERN, isPlainHttpInviteEnvironment } from './email-invites'

const storageKey = 'policy-desk.mock-workspaces.v1'
const mockEmailSettingsKey = 'zentra.mock.platform.email'
const mockInviteLimitKey = 'zentra.mock.email-invites.limit'
const mockInviteConflictKey = 'zentra.mock.email-invites.conflict'
const mockInviteEmailFailKey = 'zentra.mock.email-invites.fail'
type MockWorkspace = { id: string; name: string; createdAt: string; policyReviewEnabled?: boolean; requireMfa?: boolean; bannerUrl?: string; bannerIconUrl?: string; bannerPlaceholder?: string; lifecycleState?: 'active' | 'deleted' | 'purging'; deletedAt?: string; purgeAfter?: string; lifecycleRevision?: number; hasIntegrations?: boolean }
type MockJoinCode = WorkspaceJoinCode & { codeHash: string; code?: string }
type MockMember = WorkspaceMember & { invitedBy?: string }
type MockEmailInvite = EmailInvite & { digest: string; creatorName?: string; creatorId?: string | null }
type MockData = { workspaces: MockWorkspace[]; members: MockMember[]; joinCodes: MockJoinCode[]; emailInvites: MockEmailInvite[] }

export const mockWorkspaceMemberService: WorkspaceMemberService = {
  async listWorkspaces(user) {
    await simulateMockLoading('workspaces')
    const data = readData()
    // Deleted workspaces stay in storage for 30 days but are not active memberships.
    const activeWorkspaceIds = new Set(data.workspaces.filter((workspace) => (workspace.lifecycleState ?? 'active') === 'active').map((workspace) => workspace.id))
    const memberships = data.members.filter((member) => member.userId === user.id && activeWorkspaceIds.has(member.workspaceId))
    const active = memberships.filter((member) => member.status === 'active')
    // A pending invitation is not a membership yet; it must not hide the setup screen.
    if (!active.length && memberships.some((member) => member.status !== 'invited')) throw new WorkspaceAccessDeniedError()
    // A new user has no workspace yet; return none so the app shows workspace setup.
    if (!active.length) return []
    if (!active.some((member) => member.isDefault)) {
      active[0].isDefault = true
      writeData(data)
    }
    return active.map((member) => {
      const ws = data.workspaces.find((workspace) => workspace.id === member.workspaceId)
      return {
        id: member.workspaceId,
        ...mockBannerCopies(data, member.workspaceId),
        name: ws?.name ?? 'Workspace',
        bannerUrl: ws?.bannerUrl ?? null,
        role: member.role,
        isDefault: member.isDefault,
        canLeave: member.role !== 'owner',
        requireMfa: getMockWorkspaceMfa(member.workspaceId) ?? Boolean(ws?.requireMfa),
        ...workspaceStats(data, member.workspaceId),
      }
    })
  },
  async createWorkspace(name) {
    await simulateMockLoading()
    const user = readCurrentUser()
    if (!user) throw new Error('Sign in before creating a workspace.')
    const data = readData()
    const now = new Date().toISOString()
    const activeWorkspaceIds = new Set(data.workspaces.filter((workspace) => (workspace.lifecycleState ?? 'active') === 'active').map((workspace) => workspace.id))
    const hasWorkspace = data.members.some((member) => member.userId === user.id && member.status === 'active' && activeWorkspaceIds.has(member.workspaceId))
    const deterministicId = getMockWorkspaceId(user.id)
    const freshId = `mock-workspace-${crypto.randomUUID()}`
    // A deleted workspace keeps its row (and its old id), so the first-workspace shortcut is only
    // safe while that id is unused. Reusing it would make the new workspace inherit deleted data.
    const preferredId = hasWorkspace ? freshId : deterministicId
    const workspaceId = data.workspaces.some((workspace) => workspace.id === preferredId) ? freshId : preferredId
    const workspace: MockWorkspace = { id: workspaceId, name: name.trim(), createdAt: now }
    const isDefault = !data.members.some((member) => member.userId === user.id && member.status === 'active' && member.isDefault && activeWorkspaceIds.has(member.workspaceId))
    const owner: WorkspaceMember = { id: `mock-membership-${hash(`${workspaceId}:${user.id}`)}`, workspaceId, userId: user.id, email: user.email, name: user.name, role: 'owner', status: 'active', isDefault, createdAt: now }
    data.workspaces.push(workspace)
    data.members.push(owner)
    writeData(data)
    return workspaceId
  },
  async joinWorkspace(code) {
    await simulateMockLoading()
    const user = readCurrentUser()
    if (!user) throw new Error('Sign in before joining a workspace.')
    const data = readData()
    const normalizedCode = code.trim().toUpperCase()
    const joinCode = data.joinCodes.find((item) => item.codeHash === hash(normalizedCode))
    if (!joinCode || joinCode.revokedAt || Date.parse(joinCode.expiresAt) <= Date.now()) throw new ApiError('This join code is invalid or has expired.', 404)
    const existing = data.members.find((member) => member.workspaceId === joinCode.workspaceId && member.userId === user.id)
    if (existing?.status === 'active') throw new ApiError('You already belong to this workspace.', 409, { workspaceId: joinCode.workspaceId })
    if (existing?.status === 'disabled') throw new ApiError('Your access to this workspace is disabled. Contact an admin.', 403)
    const hasDefault = data.members.some((member) => member.userId === user.id && member.status === 'active' && member.isDefault)
    const membership: WorkspaceMember = { id: `mock-membership-${hash(`${joinCode.workspaceId}:${user.id}`)}`, workspaceId: joinCode.workspaceId, userId: user.id, email: user.email, name: user.name, role: 'reviewer', status: 'active', isDefault: !hasDefault, createdAt: new Date().toISOString() }
    if (existing) Object.assign(existing, membership)
    else data.members.push(membership)
    writeData(data)
    return joinCode.workspaceId
  },
  async updateWorkspace(workspaceId, name) {
    await simulateMockLoading()
    const data = readData()
    requireAdmin(data, workspaceId)
    const workspace = data.workspaces.find((item) => item.id === workspaceId)
    const cleaned = name.trim()
    if (!workspace) throw new Error('This workspace could not be found.')
    if (!cleaned || cleaned.length > 100) throw new Error('Enter a workspace name up to 100 characters.')
    workspace.name = cleaned
    writeData(data)
  },
  async leaveWorkspace(workspaceId) {
    await simulateMockLoading()
    const data = readData()
    const own = data.members.find((member) => member.workspaceId === workspaceId && member.userId === readCurrentUserId())
    if (!own || own.status !== 'active') throw new Error('You are not an active member of this workspace.')
    // The same rule the server enforces: the one owner leaves only after transferring ownership.
    if (own.role === 'owner') throw new Error('The workspace owner cannot leave. Transfer ownership to a security admin first.')
    data.members = data.members.filter((member) => member.id !== own.id)
    const next = data.members.find((member) => member.userId === own.userId && member.status === 'active')
    if (own.isDefault && next) next.isDefault = true
    writeData(data)
  },
  async deleteWorkspace(workspaceId, workspaceName) {
    await simulateMockLoading('workspace-delete')
    const data = readData()
    requireAdmin(data, workspaceId)
    const workspace = data.workspaces.find((item) => item.id === workspaceId)
    if (!workspace) throw new Error('This workspace could not be found.')
    if (workspaceName !== undefined && workspaceName !== workspace.name) {
      throw new ApiError('Type the exact workspace name to confirm deletion.', 422, { code: 'confirmation_mismatch' })
    }
    if (workspace.lifecycleState === 'deleted' || workspace.lifecycleState === 'purging') {
      return {
        deletedAt: workspace.deletedAt ?? new Date().toISOString(),
        purgeAfter: workspace.purgeAfter ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        revision: workspace.lifecycleRevision ?? 2,
      }
    }
    // 30-day soft delete: the workspace, its data and members stay for restore.
    const now = Date.now()
    const deletedAt = new Date(now).toISOString()
    const purgeAfter = new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString()
    workspace.lifecycleState = 'deleted'
    workspace.deletedAt = deletedAt
    workspace.purgeAfter = purgeAfter
    workspace.lifecycleRevision = (workspace.lifecycleRevision ?? 1) + 1
    for (const member of data.members) {
      if (member.workspaceId === workspaceId) member.isDefault = false
    }
    data.joinCodes = data.joinCodes.filter((item) => item.workspaceId !== workspaceId)
    data.emailInvites = data.emailInvites.filter((item) => item.workspaceId !== workspaceId)
    writeData(data)
    return { deletedAt, purgeAfter, revision: workspace.lifecycleRevision }
  },
  async uploadBanner(workspaceId, files, { signal, onProgress } = {}) {
    requireAdmin(readData(), workspaceId)
    await simulateMockUpload('banner-upload', onProgress)
    failMockUpload('banner-upload')
    // What the server does after the bytes arrive: it makes its own copies.
    await simulateMockLoading('banner-processing')
    signal?.throwIfAborted()
    const [bannerUrl, bannerIconUrl] = await Promise.all([files.wide, files.icon].map(async (file) => {
      // The server reads the bytes too, never the filename or the browser's content type.
      checkBannerImage(new Uint8Array(await file.arrayBuffer()))
      return readFileAsDataUrl(file)
    }))
    const bannerPlaceholder = await mockPlaceholder(files.wide)
    // Read again: other changes may have been saved while the pictures were on their way.
    const data = readData()
    const workspace = data.workspaces.find((item) => item.id === workspaceId)
    if (!workspace) throw new Error('This workspace could not be found.')
    Object.assign(workspace, { bannerUrl, bannerIconUrl, bannerPlaceholder: bannerPlaceholder ?? undefined })
    writeData(data)
    return { bannerUrl, bannerIconUrl, bannerPlaceholder }
  },
  async deleteBanner(workspaceId) {
    await simulateMockLoading()
    const data = readData()
    requireAdmin(data, workspaceId)
    const workspace = data.workspaces.find((item) => item.id === workspaceId)
    if (!workspace) throw new Error('This workspace could not be found.')
    delete workspace.bannerUrl
    delete workspace.bannerIconUrl
    delete workspace.bannerPlaceholder
    writeData(data)
  },
  async listMembers(workspaceId) {
    await simulateMockLoading('members')
    const data = readData()
    const members = data.members.filter((member) => member.workspaceId === workspaceId)
    if (!members.length) throw new Error('Workspace not found or you do not have access.')
    const caller = members.find((member) => member.userId === readCurrentUserId())
    if (!caller || caller.status !== 'active') throw new Error('You are not an active member of this workspace.')
    const canManage = caller.role === 'owner'
    const result: {
      members: WorkspaceMember[]
      canManage: boolean
      emailInvites?: EmailInvitePage
      inviteEmail?: InviteEmailAvailability
    } = {
      members: [...members].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      canManage,
    }
    if (canManage) {
      result.emailInvites = paginateMockInvites(data, workspaceId, null, 20)
      result.inviteEmail = readMockInviteEmail()
    }
    return result
  },
  async listEmailInvites(workspaceId, { cursor = null, limit = 20 } = {}) {
    await simulateMockLoading()
    const data = readData()
    requireAdmin(data, workspaceId)
    return paginateMockInvites(data, workspaceId, cursor, Math.min(100, Math.max(1, limit)))
  },
  async createEmailInvite(workspaceId, email, delivery) {
    await simulateMockLoading()
    const limitSeconds = readMockRateLimit()
    if (limitSeconds) throw new ApiError('Too many invitations. Try again later.', 429, { code: 'rate_limited', retryAfterSeconds: limitSeconds })
    const data = readData()
    const normalized = email.trim().toLowerCase()
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(normalized) || normalized.length > 254) {
      throw new ApiError('Invalid request.', 422, { code: 'validation_error' })
    }
    const workspaceMembers = requireAdmin(data, workspaceId)
    if (workspaceMembers.some((member) => member.status !== 'invited' && member.email.toLowerCase() === normalized)) {
      throw new ApiError('This person is already a member.', 409, { code: 'membership_exists' })
    }
    const existingOpen = data.emailInvites.find((item) => item.workspaceId === workspaceId && item.email === normalized && item.status === 'pending' && Date.parse(item.expiresAt) > Date.now())
    if (existingOpen) throw new ApiError('An invitation is already pending.', 409, { code: 'invite_exists' })

    const emailAvailability = readMockInviteEmail()
    if (delivery === 'email' && (emailAvailability.state !== 'available' || isPlainHttpInviteEnvironment())) {
      throw new ApiError('Copy the link instead.', 409, { code: 'email_unavailable' })
    }

    const token = createMockInviteToken()
    const now = new Date()
    const expiresAt = new Date(now.getTime() + 7 * 86_400_000).toISOString()
    const failedCode = delivery === 'email' ? readMockEmailFailure() : null
    const caller = readCurrentUser()
    const invite: MockEmailInvite = {
      id: `mock-invite-${crypto.randomUUID()}`,
      workspaceId,
      email: normalized,
      role: 'reviewer',
      generation: 1,
      createdAt: now.toISOString(),
      expiresAt,
      status: 'pending',
      delivery: delivery === 'email'
        ? {
            state: failedCode ? 'failed' : 'queued',
            failureCode: failedCode,
            updatedAt: now.toISOString(),
            service: emailAvailability.service,
          }
        : {
            state: 'none',
            failureCode: null,
            updatedAt: null,
            service: null,
          },
      digest: mockTokenDigest(token),
      creatorName: caller?.name ?? 'Workspace owner',
      creatorId: caller?.id ?? null,
    }
    data.emailInvites = data.emailInvites.filter((item) => !(item.workspaceId === workspaceId && item.email === normalized && item.status === 'pending'))
    data.emailInvites.unshift(invite)
    writeData(data)
    return { invite: stripInviteSecret(invite), inviteUrl: `${window.location.origin}/invite#token=${token}` }
  },
  async rotateEmailInvite(workspaceId, inviteId, delivery, expectedGeneration) {
    await simulateMockLoading()
    const limitSeconds = readMockRateLimit()
    if (limitSeconds) throw new ApiError('Too many invitations. Try again later.', 429, { code: 'rate_limited', retryAfterSeconds: limitSeconds })
    if (consumeMockConflictFlag()) {
      throw new ApiError('Refresh the invitations and try again.', 409, { code: 'generation_conflict' })
    }
    const data = readData()
    requireAdmin(data, workspaceId)
    const invite = data.emailInvites.find((item) => item.workspaceId === workspaceId && item.id === inviteId)
    if (!invite) throw new ApiError('This invitation is unavailable.', 404, { code: 'invite_not_found' })
    if (invite.status === 'accepted' || invite.status === 'cancelled') {
      throw new ApiError('This invitation is unavailable.', 409, { code: 'invite_finished' })
    }
    if (invite.generation !== expectedGeneration) {
      throw new ApiError('Refresh the invitations and try again.', 409, { code: 'generation_conflict' })
    }
    const emailAvailability = readMockInviteEmail()
    if (delivery === 'email' && (emailAvailability.state !== 'available' || isPlainHttpInviteEnvironment())) {
      throw new ApiError('Copy the link instead.', 409, { code: 'email_unavailable' })
    }
    const token = createMockInviteToken()
    const now = new Date()
    const failedCode = delivery === 'email' ? readMockEmailFailure() : null
    invite.generation += 1
    invite.expiresAt = new Date(now.getTime() + 7 * 86_400_000).toISOString()
    invite.status = 'pending'
    invite.digest = mockTokenDigest(token)
    invite.delivery = delivery === 'email'
      ? {
          state: failedCode ? 'failed' : 'queued',
          failureCode: failedCode,
          updatedAt: now.toISOString(),
          service: emailAvailability.service,
        }
      : {
          state: 'none',
          failureCode: null,
          updatedAt: null,
          service: null,
        }
    writeData(data)
    return { invite: stripInviteSecret(invite), inviteUrl: `${window.location.origin}/invite#token=${token}` }
  },
  async cancelEmailInvite(workspaceId, inviteId) {
    await simulateMockLoading()
    const data = readData()
    requireAdmin(data, workspaceId)
    const invite = data.emailInvites.find((item) => item.workspaceId === workspaceId && item.id === inviteId)
    if (!invite) throw new ApiError('This invitation is unavailable.', 404, { code: 'invite_not_found' })
    if (invite.status === 'accepted') throw new ApiError('This invitation is unavailable.', 409, { code: 'invite_finished' })
    invite.status = 'cancelled'
    writeData(data)
  },
  async inspectEmailInvite(token) {
    await simulateMockLoading()
    if (!INVITE_TOKEN_PATTERN.test(token)) throw new ApiError('Invalid invitation link.', 422, { code: 'validation_error' })
    const data = readData()
    const invite = findLiveMockInvite(data, token)
    if (!invite) throw new ApiError('This invitation is unavailable.', 404, { code: 'invite_unavailable' })
    const workspace = data.workspaces.find((item) => item.id === invite.workspaceId)
    const at = invite.email.indexOf('@')
    return {
      role: 'reviewer',
      expiresAt: invite.expiresAt,
      workspaceName: workspace?.name ?? 'Workspace',
      inviterName: invite.creatorName || 'Workspace owner',
      maskedEmail: at > 0 ? `${invite.email[0]}***@${invite.email.slice(at + 1)}` : '***',
    }
  },
  async acceptEmailInvite(token) {
    await simulateMockLoading()
    if (!INVITE_TOKEN_PATTERN.test(token)) throw new ApiError('Invalid invitation link.', 422, { code: 'validation_error' })
    const user = readCurrentUser()
    if (!user) throw new ApiError('Sign in required.', 401, { code: 'sign_in_required' })
    const data = readData()
    const invite = findLiveMockInvite(data, token)
    if (!invite) throw new ApiError('This invitation is unavailable.', 404, { code: 'invite_unavailable' })
    if (user.email.trim().toLowerCase() !== invite.email.trim().toLowerCase()) {
      throw new ApiError('Sign in with the invited address.', 403, { code: 'invite_account_mismatch' })
    }
    const existing = data.members.find((item) => item.workspaceId === invite.workspaceId && (item.userId === user.id || item.email.toLowerCase() === invite.email))
    if (existing?.status === 'disabled') {
      throw new ApiError('Your membership is disabled.', 403, { code: 'membership_disabled' })
    }
    const hasDefault = data.members.some((item) => item.userId === user.id && item.status === 'active' && item.isDefault)
    if (existing && existing.status === 'invited') {
      existing.userId = user.id
      existing.name = user.name
      existing.email = invite.email
      existing.role = 'reviewer'
      existing.status = 'active'
      existing.isDefault = !hasDefault
    } else if (!existing) {
      data.members.push({
        id: `mock-membership-${hash(`${invite.workspaceId}:${user.id}`)}`,
        workspaceId: invite.workspaceId,
        userId: user.id,
        email: invite.email,
        name: user.name,
        role: 'reviewer',
        status: 'active',
        isDefault: !hasDefault,
        createdAt: new Date().toISOString(),
      })
    }
    invite.status = 'accepted'
    writeData(data)
    return { success: true, workspaceId: invite.workspaceId }
  },
  async listJoinCodes(workspaceId) {
    await simulateMockLoading()
    const data = readData()
    requireAdmin(data, workspaceId)
    return data.joinCodes.filter((item) => item.workspaceId === workspaceId).map(({ id, workspaceId: codeWorkspaceId, expiresAt, createdAt, revokedAt, code }) => ({ id, workspaceId: codeWorkspaceId, expiresAt, createdAt, revokedAt, codeAvailable: Boolean(code) }))
  },
  async createJoinCode(workspaceId, expiresInDays) {
    await simulateMockLoading()
    if (![1, 7, 30].includes(expiresInDays)) throw new Error('Choose an expiration of 1, 7, or 30 days.')
    const data = readData()
    requireAdmin(data, workspaceId)
    const code = createCode()
    const now = new Date()
    const joinCode: MockJoinCode = { id: `mock-join-code-${hash(`${workspaceId}:${code}`)}`, workspaceId, codeHash: hash(code), code, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + expiresInDays * 86400000).toISOString(), revokedAt: null, codeAvailable: true }
    data.joinCodes.push(joinCode)
    writeData(data)
    return { id: joinCode.id, workspaceId: joinCode.workspaceId, expiresAt: joinCode.expiresAt, createdAt: joinCode.createdAt, revokedAt: null, code, codeAvailable: true } satisfies CreatedWorkspaceJoinCode
  },
  async revealJoinCode(workspaceId, codeId) {
    await simulateMockLoading()
    const data = readData()
    requireAdmin(data, workspaceId)
    const joinCode = data.joinCodes.find((item) => item.workspaceId === workspaceId && item.id === codeId)
    if (!joinCode?.code) throw new Error('This code cannot be revealed. It was created before code recovery was enabled.')
    return joinCode.code
  },
  async revokeJoinCode(workspaceId, codeId) {
    await simulateMockLoading()
    const data = readData()
    requireAdmin(data, workspaceId)
    const joinCode = data.joinCodes.find((item) => item.workspaceId === workspaceId && item.id === codeId)
    if (!joinCode) throw new Error('This join code is no longer available.')
    joinCode.revokedAt = new Date().toISOString()
    writeData(data)
  },
  async setRole(workspaceId, memberId, role) {
    await simulateMockLoading()
    const data = readData()
    const members = requireAdmin(data, workspaceId)
    const member = requireMember(members, memberId)
    // The type already keeps 'owner' out; the checks stay for anyone writing to storage by hand.
    if (member.role === 'owner') throw new Error('The workspace owner cannot be removed or demoted. Transfer ownership first.')
    if ((role as WorkspaceRole) === 'owner') throw new Error('A second owner can only be created by transferring ownership.')
    member.role = role
    writeData(data)
  },
  async setStatus(workspaceId, memberId, status) {
    await simulateMockLoading()
    const data = readData()
    const members = requireAdmin(data, workspaceId)
    const member = requireMember(members, memberId)
    if (member.role === 'owner' && status !== 'active') throw new Error('The workspace owner cannot be removed or demoted. Transfer ownership first.')
    member.status = status
    writeData(data)
  },
  async remove(workspaceId, memberId) {
    await simulateMockLoading()
    const data = readData()
    const members = requireAdmin(data, workspaceId)
    const member = requireMember(members, memberId)
    if (member.role === 'owner') throw new Error('The workspace owner cannot be removed or demoted. Transfer ownership first.')
    data.members = data.members.filter((item) => item.id !== memberId)
    writeData(data)
  },
  async transferOwnership(workspaceId, memberId) {
    await simulateMockLoading()
    const data = readData()
    const members = requireAdmin(data, workspaceId)
    const member = requireMember(members, memberId)
    // The same rules the database function re-verifies: an active security admin, and never yourself.
    if (member.role !== 'security_admin' || member.status !== 'active') throw new Error('Ownership can only be transferred to an active security admin.')
    const own = members.find((item) => item.userId === readCurrentUserId())
    if (own && member.id === own.id) throw new Error('You already own this workspace.')
    member.role = 'owner'
    if (own) own.role = 'security_admin'
    writeData(data)
  },
}

/** Counts and last activity for the picker, read from the mock stores the way the server reads its tables. */
function workspaceStats(data: MockData, workspaceId: string) {
  const members = data.members.filter((member) => member.workspaceId === workspaceId && member.status === 'active')
  const policies = readRows('policy-desk.policies.v2', workspaceId)
  const stamps = [...members.map((member) => member.createdAt), ...policies.map((row) => row.updatedAt), ...readRows('policy-desk.activity.v1', workspaceId).map((row) => row.occurredAt)].filter((stamp): stamp is string => typeof stamp === 'string' && !Number.isNaN(Date.parse(stamp)))
  const latest = stamps.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null
  return { memberCount: members.length, policyCount: policies.length, lastActivityAt: latest }
}
function readRows(key: string, workspaceId: string): Array<{ updatedAt?: unknown; occurredAt?: unknown }> {
  try {
    const rows: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]')
    return Array.isArray(rows) ? rows.filter((row) => row && typeof row === 'object' && (row as { workspaceId?: unknown }).workspaceId === workspaceId) : []
  } catch { return [] }
}
function requireAdmin(data: MockData, workspaceId: string) {
  const members = data.members.filter((member) => member.workspaceId === workspaceId)
  const caller = members.find((member) => member.userId === readCurrentUserId())
  if (!caller || caller.status !== 'active') throw new Error('You are not an active member of this workspace.')
  if (caller.role !== 'owner') throw new Error('Only the workspace owner can manage members.')
  return members
}
function requireMember(members: WorkspaceMember[], id: string) {
  const member = members.find((item) => item.id === id)
  if (!member) throw new Error('That member is no longer in this workspace.')
  return member
}
function readCurrentUserId() {
  return readCurrentUser()?.id ?? ''
}
function readCurrentUser() {
  try { return JSON.parse(window.localStorage.getItem('policy-desk.mock-auth.v1') ?? 'null') as { id: string; email: string; name: string } | null } catch { return null }
}
function readData(): MockData {
  try {
    const data = JSON.parse(window.localStorage.getItem(storageKey) ?? '{"workspaces":[],"members":[]}') as Partial<MockData>
    // Data saved before the Owner/Security admin/Reviewer roles used a single 'admin'; read it as the owner.
    const members = (data.members ?? []).map((member) => (member.role as string) === 'admin' ? { ...member, role: 'owner' as const } : member)
    const emailInvites = Array.isArray(data.emailInvites) ? data.emailInvites.map(normalizeMockInvite) : []
    return { workspaces: data.workspaces ?? [], members, joinCodes: data.joinCodes ?? [], emailInvites }
  } catch { return { workspaces: [], members: [], joinCodes: [], emailInvites: [] } }
}

function normalizeMockInvite(raw: MockEmailInvite): MockEmailInvite {
  const status = raw.status === 'pending' && Date.parse(raw.expiresAt) <= Date.now() ? 'expired' : raw.status
  return { ...raw, status }
}

function stripInviteSecret(invite: MockEmailInvite): EmailInvite {
  return {
    id: invite.id,
    workspaceId: invite.workspaceId,
    email: invite.email,
    role: invite.role,
    generation: invite.generation,
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
    status: invite.status === 'pending' && Date.parse(invite.expiresAt) <= Date.now() ? 'expired' : invite.status,
    delivery: invite.delivery,
  }
}

function paginateMockInvites(data: MockData, workspaceId: string, cursor: string | null, limit: number): EmailInvitePage {
  const sorted = data.emailInvites
    .filter((item) => item.workspaceId === workspaceId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id))
  const startIndex = cursor ? Math.max(0, sorted.findIndex((item) => item.id === cursor) + 1) : 0
  const slice = sorted.slice(startIndex, startIndex + limit)
  const nextCursor = startIndex + limit < sorted.length ? slice[slice.length - 1]?.id ?? null : null
  return { items: slice.map(stripInviteSecret), nextCursor }
}

function findLiveMockInvite(data: MockData, token: string): MockEmailInvite | null {
  const digest = mockTokenDigest(token)
  const invite = data.emailInvites.find((item) => item.digest === digest)
  if (!invite || invite.status !== 'pending' || Date.parse(invite.expiresAt) <= Date.now()) return null
  return invite
}

function readMockInviteEmail(): InviteEmailAvailability {
  try {
    const raw = window.localStorage.getItem(mockEmailSettingsKey)
    if (!raw) return { state: 'off', service: null }
    const parsed = JSON.parse(raw) as { activeServiceId?: string | null; emailLinkState?: string; services?: Array<{ id?: string; provider?: string }> }
    if (!parsed.activeServiceId || parsed.emailLinkState !== 'available') return { state: 'off', service: null }
    const active = parsed.services?.find((item) => item.id === parsed.activeServiceId)
    const providerMap: Record<string, EmailInviteServiceName> = {
      brevo: 'Brevo',
      resend: 'Resend',
      ses: 'Amazon SES',
      other: 'Other',
    }
    return { state: 'available', service: active?.provider ? (providerMap[active.provider] ?? 'Other') : null }
  } catch {
    return { state: 'off', service: null }
  }
}

function readMockRateLimit(): number {
  try {
    const value = Number(window.localStorage.getItem(mockInviteLimitKey) ?? 0)
    return Number.isFinite(value) && value > 0 ? value : 0
  } catch { return 0 }
}

function readMockEmailFailure(): string | null {
  try { return window.localStorage.getItem(mockInviteEmailFailKey) || null }
  catch { return null }
}

function consumeMockConflictFlag(): boolean {
  try {
    const active = window.localStorage.getItem(mockInviteConflictKey)
    if (!active) return false
    window.localStorage.removeItem(mockInviteConflictKey)
    return true
  } catch { return false }
}

function createMockInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Deterministic 64-hex mock digest so raw invite tokens are never stored in localStorage. */
export function mockTokenDigest(token: string): string {
  const chunks: string[] = []
  for (let i = 0; i < 8; i += 1) {
    let h = (2166136261 ^ (i * 16777619)) >>> 0
    for (let j = 0; j < token.length; j += 1) {
      h = Math.imul(h ^ token.charCodeAt(j), 16777619) >>> 0
    }
    chunks.push(h.toString(16).padStart(8, '0'))
  }
  return chunks.join('')
}
function writeData(data: MockData) {
  try { window.localStorage.setItem(storageKey, JSON.stringify(data)) }
  catch { throw new Error('Your browser could not save workspace members. Check its storage settings and try again.') }
}
function hash(value: string) { let result = 2166136261; for (const character of value) result = Math.imul(result ^ character.charCodeAt(0), 16777619); return (result >>> 0).toString(36) }

/** The same rules the server enforces, so the mock project behaves like the real one. */
function checkBannerImage(bytes: Uint8Array) {
  const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  const isWebp = bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  if (bytes.length === 0) throw new Error('The selected file is empty.')
  if (!isPng && !isJpeg && !isWebp) throw new Error('Workspace banner must be a PNG, JPEG, or WebP image.')
  if (bytes.length > 10 * 1024 * 1024) throw new Error('Workspace banner must be 10 MB or smaller.')
}

/** Like the server: a few dozen bytes to show blurred, and none for a picture that can be see-through. */
async function mockPlaceholder(wide: File) {
  if (wide.type !== 'image/jpeg') return null
  const bitmap = await createImageBitmap(wide)
  const canvas = document.createElement('canvas')
  canvas.width = 16
  canvas.height = Math.max(1, Math.round(bitmap.height * 16 / bitmap.width))
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return canvas.toDataURL('image/webp', 0.4)
}

function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(String(reader.result)))
    reader.addEventListener('error', () => reject(new Error('The image could not be read. Try another file.')))
    reader.readAsDataURL(file)
  })
}

export function getMockWorkspaceId(userId: string) { return `mock-workspace-${hash(userId)}` }

/** The signed-in mock user's role in a workspace, for mirroring API permission checks. */
export function getMockWorkspaceAccess(workspaceId: string) {
  const data = readData()
  const members = data.members.filter((member) => member.workspaceId === workspaceId)
  const user = readCurrentUser()
  const caller = members.find((member) => member.userId === user?.id && member.status === 'active')
  const workspace = data.workspaces.find((workspace) => workspace.id === workspaceId)
  // Review is off unless an admin turned it on.
  const policyReviewEnabled = workspace?.policyReviewEnabled === true
  return { user, role: caller?.role ?? null, workspaceName: workspace?.name ?? 'Workspace', activeAdminCount: members.filter((member) => ['owner', 'security_admin'].includes(member.role) && member.status === 'active').length, policyReviewEnabled }
}

export function getMockWorkspaceBanner(workspaceId: string) {
  const data = readData()
  return { bannerUrl: data.workspaces.find((workspace) => workspace.id === workspaceId)?.bannerUrl ?? null, ...mockBannerCopies(data, workspaceId) }
}

export function setMockPolicyReview(workspaceId: string, enabled: boolean) {
  const data = readData()
  const workspace = data.workspaces.find((item) => item.id === workspaceId)
  if (!workspace) throw new Error('This workspace could not be found.')
  workspace.policyReviewEnabled = enabled
  writeData(data)
}
function createCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  const value = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()
  return `PD-${value.match(/.{4}/g)!.join('-')}`
}

function mockBannerCopies(data: ReturnType<typeof readData>, workspaceId: string) {
  const workspace = data.workspaces.find((candidate) => candidate.id === workspaceId)
  return { bannerIconUrl: workspace?.bannerIconUrl ?? null, bannerPlaceholder: workspace?.bannerPlaceholder ?? null }
}
