import { failMockUpload, simulateMockLoading, simulateMockUpload } from '@/libs/mock-delay'
import type { CreatedWorkspaceJoinCode, WorkspaceInvite, WorkspaceJoinCode, WorkspaceMember, WorkspaceMemberService, WorkspaceRole } from './types'
import { WorkspaceAccessDeniedError } from './errors'
import { ApiError } from '@/libs/api/client'

const storageKey = 'policy-desk.mock-workspaces.v1'
type MockWorkspace = { id: string; name: string; createdAt: string; policyReviewEnabled?: boolean; bannerUrl?: string; bannerIconUrl?: string; bannerPlaceholder?: string }
type MockJoinCode = WorkspaceJoinCode & { codeHash: string; code?: string }
type MockMember = WorkspaceMember & { invitedBy?: string }
type MockData = { workspaces: MockWorkspace[]; members: MockMember[]; joinCodes: MockJoinCode[] }

export const mockWorkspaceMemberService: WorkspaceMemberService = {
  async listWorkspaces(user) {
    await simulateMockLoading('workspaces')
    const data = readData()
    const active = data.members.filter((member) => member.userId === user.id && member.status === 'active')
    // A pending invitation is not a membership yet; it must not hide the setup screen.
    if (!active.length && data.members.some((member) => member.userId === user.id && member.status !== 'invited')) throw new WorkspaceAccessDeniedError()
    // A new user has no workspace yet; return none so the app shows workspace setup.
    if (!active.length) return []
    if (!active.some((member) => member.isDefault)) {
      active[0].isDefault = true
      writeData(data)
    }
    return active.map((member) => ({ id: member.workspaceId, ...mockBannerCopies(data, member.workspaceId), name: data.workspaces.find((workspace) => workspace.id === member.workspaceId)?.name ?? 'Workspace', bannerUrl: data.workspaces.find((workspace) => workspace.id === member.workspaceId)?.bannerUrl ?? null, role: member.role, isDefault: member.isDefault, canLeave: member.role !== 'owner', ...workspaceStats(data, member.workspaceId) }))
  },
  async listInvites() {
    await simulateMockLoading()
    const user = readCurrentUser()
    const data = readData()
    if (!user) return []
    return data.members
      .filter((member) => member.userId === user.id && member.status === 'invited')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((member): WorkspaceInvite => ({ inviteId: member.id, workspaceId: member.workspaceId, workspaceName: data.workspaces.find((workspace) => workspace.id === member.workspaceId)?.name ?? 'Workspace', workspaceBannerUrl: data.workspaces.find((workspace) => workspace.id === member.workspaceId)?.bannerUrl ?? null, workspaceBannerIconUrl: mockBannerCopies(data, member.workspaceId).bannerIconUrl, workspaceBannerPlaceholder: mockBannerCopies(data, member.workspaceId).bannerPlaceholder, invitedBy: member.invitedBy ?? '', invitedAt: member.createdAt }))
  },
  async acceptInvite(inviteId) {
    await simulateMockLoading()
    const user = readCurrentUser()
    if (!user) throw new Error('Sign in to accept this invitation.')
    const data = readData()
    const member = data.members.find((item) => item.id === inviteId && item.userId === user.id)
    if (!inviteId) throw new Error('Choose a valid invitation.')
    if (!member) throw new Error('This invitation is no longer available. Ask for a new one.')
    if (member.status === 'active') throw new Error('You already belong to this workspace.')
    if (member.status !== 'invited') throw new Error('This invitation is no longer available. Ask for a new one.')
    // One conditional update, like the server: a double click cannot accept twice.
    member.status = 'active'
    member.name = user.name
    member.email = user.email
    if (!data.members.some((item) => item.userId === user.id && item.status === 'active' && item.isDefault)) member.isDefault = true
    writeData(data)
    return member.workspaceId
  },
  async declineInvite(inviteId) {
    await simulateMockLoading()
    const user = readCurrentUser()
    if (!user) throw new Error('Sign in to decline this invitation.')
    const data = readData()
    const member = data.members.find((item) => item.id === inviteId && item.userId === user.id)
    if (!inviteId) throw new Error('Choose a valid invitation.')
    if (!member) throw new Error('This invitation is no longer available. Ask for a new one.')
    if (member.status === 'active') throw new Error('You already belong to this workspace.')
    if (member.status !== 'invited') throw new Error('This invitation is no longer available. Ask for a new one.')
    data.members = data.members.filter((item) => item.id !== inviteId)
    writeData(data)
  },
  async createWorkspace(name) {
    await simulateMockLoading()
    const user = readCurrentUser()
    if (!user) throw new Error('Sign in before creating a workspace.')
    const data = readData()
    const now = new Date().toISOString()
    const hasWorkspace = data.members.some((member) => member.userId === user.id && member.status === 'active')
    const workspaceId = hasWorkspace ? `mock-workspace-${crypto.randomUUID()}` : getMockWorkspaceId(user.id)
    const workspace: MockWorkspace = { id: workspaceId, name: name.trim(), createdAt: now }
    const isDefault = !data.members.some((member) => member.userId === user.id && member.status === 'active' && member.isDefault)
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
  async deleteWorkspace(workspaceId) {
    await simulateMockLoading()
    const data = readData()
    requireAdmin(data, workspaceId)
    data.workspaces = data.workspaces.filter((item) => item.id !== workspaceId)
    data.members = data.members.filter((item) => item.workspaceId !== workspaceId)
    data.joinCodes = data.joinCodes.filter((item) => item.workspaceId !== workspaceId)
    writeData(data)
    removeWorkspaceRows('policy-desk.policies.v2', workspaceId)
    removeWorkspaceRows('policy-desk.policies.v1', workspaceId)
    removeWorkspaceRows('policy-desk.activity.v1', workspaceId)
    removeWorkspaceRows('policy-desk.labels.v1', workspaceId)
    removeWorkspaceRows('policy-desk.approval-history.v1', workspaceId)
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
    return { members: [...members].sort((a, b) => a.createdAt.localeCompare(b.createdAt)), canManage: caller.role === 'owner' }
  },
  async invite(workspaceId, email) {
    await simulateMockLoading()
    const data = readData()
    const normalized = email.trim().toLowerCase()
    const workspaceMembers = requireAdmin(data, workspaceId)
    if (workspaceMembers.some((member) => member.email.toLowerCase() === normalized)) throw new Error('This email already belongs to the workspace.')
    const account = data.members.find((member) => member.userId && member.email.toLowerCase() === normalized)
    if (!account) throw new Error('No registered account was found for that email. Email invites only add existing accounts—share a join code for new teammates.')
    // The invitation is pending: the invited account gets access only when they accept it.
    data.members.push({ id: `mock-membership-${hash(`${workspaceId}:${account.userId}`)}`, workspaceId, userId: account.userId, email: normalized, name: account.name, role: 'reviewer', status: 'invited', isDefault: false, createdAt: new Date().toISOString(), invitedBy: readCurrentUser()?.name ?? '' })
    writeData(data)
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
    return { workspaces: data.workspaces ?? [], members, joinCodes: data.joinCodes ?? [] }
  } catch { return { workspaces: [], members: [], joinCodes: [] } }
}
function writeData(data: MockData) {
  try { window.localStorage.setItem(storageKey, JSON.stringify(data)) }
  catch { throw new Error('Your browser could not save workspace members. Check its storage settings and try again.') }
}
function removeWorkspaceRows(key: string, workspaceId: string) {
  try {
    const stored = window.localStorage.getItem(key)
    if (!stored) return
    const rows: unknown = JSON.parse(stored)
    if (!Array.isArray(rows)) return
    window.localStorage.setItem(key, JSON.stringify(rows.filter((row) => !row || typeof row !== 'object' || (row as { workspaceId?: unknown }).workspaceId !== workspaceId)))
  } catch { throw new Error('Could not remove all local workspace data. Try again.') }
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
