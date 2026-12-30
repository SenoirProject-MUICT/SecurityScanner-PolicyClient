import { apiRequest, ApiError, ApiRoute, fileUploadForm, HttpMethod, queryString } from '@/libs/api/client'
import { WorkspaceAccessDeniedError } from './errors'
import type { AcceptedEmailInvite, CreatedWorkspaceJoinCode, EmailInvitePage, InspectedEmailInvite, InviteEmailAvailability, IssuedEmailInvite, WorkspaceBanner, WorkspaceJoinCode, WorkspaceMember, WorkspaceMemberService, WorkspaceOption, WorkspaceRole } from './types'

type FunctionMember = { id: string; workspace_id: string; user_id: string | null; email: string | null; display_name: string; avatar_url?: string | null; role: WorkspaceRole; status: WorkspaceMember['status']; is_default: boolean; created_at: string }

export const apiWorkspaceMemberService: WorkspaceMemberService = {
  async listWorkspaces() {
    try {
      const data = await invoke<{ workspaces: Array<{ workspaceId: string; name: string; bannerUrl: string | null; bannerIconUrl?: string | null; bannerPlaceholder?: string | null; role: WorkspaceRole; isDefault: boolean; memberCount?: number; policyCount?: number; lastActivityAt?: string | null; canLeave?: boolean; requireMfa?: boolean }> }>({ action: 'list-workspaces' })
      return data.workspaces.map((workspace): WorkspaceOption => ({ id: workspace.workspaceId, name: workspace.name, bannerUrl: workspace.bannerUrl, bannerIconUrl: workspace.bannerIconUrl ?? null, bannerPlaceholder: workspace.bannerPlaceholder ?? null, role: workspace.role, isDefault: workspace.isDefault, memberCount: workspace.memberCount ?? null, policyCount: workspace.policyCount ?? null, lastActivityAt: workspace.lastActivityAt ?? null, canLeave: workspace.canLeave ?? workspace.role !== 'owner', requireMfa: Boolean(workspace.requireMfa) }))
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) throw new WorkspaceAccessDeniedError(error.message)
      throw error
    }
  },
  async createWorkspace(name) { return (await invoke<{ workspace: { workspaceId: string } }>({ action: 'create-workspace', name })).workspace.workspaceId },
  async joinWorkspace(code) { return (await invoke<{ workspaceId?: string }>({ action: 'join-workspace', code })).workspaceId },
  async updateWorkspace(workspaceId, name) { await invoke({ action: 'update-workspace', workspaceId, name }) },
  async deleteWorkspace(workspaceId, workspaceName) {
    const data = await invoke<{ deletedAt: string; purgeAfter: string; revision: number }>({ action: 'delete-workspace', workspaceId, ...(workspaceName !== undefined ? { workspaceName } : {}) })
    return { deletedAt: data.deletedAt, purgeAfter: data.purgeAfter, revision: data.revision }
  },
  async leaveWorkspace(workspaceId) { await invoke({ action: 'leave-workspace', workspaceId }) },
  async uploadBanner(workspaceId, { wide, icon }, { signal, onProgress } = {}) {
    const form = fileUploadForm(wide)
    form.append('icon', icon)
    return apiRequest<WorkspaceBanner>(ApiRoute.workspaces.banner(workspaceId), {
      method: HttpMethod.Post,
      data: form,
      signal,
      onUploadProgress: (event) => { if (event.total) onProgress?.(event.loaded / event.total) },
    })
  },
  async deleteBanner(workspaceId) { await apiRequest<void>(ApiRoute.workspaces.banner(workspaceId), { method: HttpMethod.Delete }) },
  async listMembers(workspaceId) {
    const data = await invoke<{ members: FunctionMember[]; canManage: boolean; emailInvites?: EmailInvitePage; inviteEmail?: InviteEmailAvailability }>({ action: 'list-members', workspaceId })
    return {
      members: data.members.map(mapMember),
      canManage: data.canManage,
      emailInvites: data.emailInvites,
      inviteEmail: data.inviteEmail,
    }
  },
  async listEmailInvites(workspaceId, { cursor = null, limit = 20 } = {}) {
    const params: Record<string, string> = { limit: String(limit) }
    if (cursor) params.cursor = cursor
    return apiRequest<EmailInvitePage>(`${ApiRoute.workspaces.emailInvites(workspaceId)}${queryString(params)}`)
  },
  async createEmailInvite(workspaceId, email, delivery) {
    return apiRequest<IssuedEmailInvite>(ApiRoute.workspaces.emailInvites(workspaceId), {
      method: HttpMethod.Post,
      data: { email: email.trim(), delivery },
    })
  },
  async rotateEmailInvite(workspaceId, inviteId, delivery, expectedGeneration) {
    return apiRequest<IssuedEmailInvite>(ApiRoute.workspaces.rotateEmailInvite(workspaceId, inviteId), {
      method: HttpMethod.Post,
      data: { delivery, expectedGeneration },
    })
  },
  async cancelEmailInvite(workspaceId, inviteId) {
    await apiRequest<void>(ApiRoute.workspaces.cancelEmailInvite(workspaceId, inviteId), {
      method: HttpMethod.Delete,
    })
  },
  async inspectEmailInvite(token) {
    return apiRequest<InspectedEmailInvite>(ApiRoute.auth.inspectEmailInvite, {
      method: HttpMethod.Post,
      data: { token },
    }, false)
  },
  async acceptEmailInvite(token) {
    return apiRequest<AcceptedEmailInvite>(ApiRoute.auth.acceptEmailInvite, {
      method: HttpMethod.Post,
      data: { token },
    }, true)
  },
  async listJoinCodes(workspaceId) {
    const data = await invoke<{ joinCodes: Array<{ id: string; workspace_id: string; expires_at: string; created_at: string; revoked_at: string | null; code_available: boolean }> }>({ action: 'list-join-codes', workspaceId })
    return data.joinCodes.map((code): WorkspaceJoinCode => ({ id: code.id, workspaceId: code.workspace_id, expiresAt: code.expires_at, createdAt: code.created_at, revokedAt: code.revoked_at, codeAvailable: code.code_available }))
  },
  async createJoinCode(workspaceId, expiresInDays) {
    const data = await invoke<{ joinCode: { id: string; workspace_id: string; code: string; expires_at: string; created_at: string } }>({ action: 'create-join-code', workspaceId, expiresInDays })
    return { id: data.joinCode.id, workspaceId: data.joinCode.workspace_id, code: data.joinCode.code, expiresAt: data.joinCode.expires_at, createdAt: data.joinCode.created_at, revokedAt: null, codeAvailable: true } satisfies CreatedWorkspaceJoinCode
  },
  async revealJoinCode(workspaceId, codeId) { return (await invoke<{ code: string }>({ action: 'reveal-join-code', workspaceId, codeId })).code },
  async revokeJoinCode(workspaceId, codeId) { await invoke({ action: 'revoke-join-code', workspaceId, codeId }) },
  async setRole(workspaceId, memberId, role) { await invoke({ action: 'set-role', workspaceId, memberId, role }) },
  async setStatus(workspaceId, memberId, status) { await invoke({ action: 'set-status', workspaceId, memberId, status }) },
  async remove(workspaceId, memberId) { await invoke({ action: 'remove', workspaceId, memberId }) },
  async transferOwnership(workspaceId, memberId) { await invoke({ action: 'transfer-ownership', workspaceId, memberId }) },
}

async function invoke<T = unknown>(body: Record<string, unknown>): Promise<T> {
  return apiRequest<T>(ApiRoute.workspaceMembers, { method: HttpMethod.Post, data: body })
}

function mapMember(row: FunctionMember): WorkspaceMember {
  return { id: row.id, workspaceId: row.workspace_id, userId: row.user_id, email: row.email ?? '', name: row.display_name || row.email?.split('@')[0] || 'Workspace member', avatarUrl: row.avatar_url ?? null, role: row.role, status: row.status, isDefault: row.is_default, createdAt: row.created_at }
}
