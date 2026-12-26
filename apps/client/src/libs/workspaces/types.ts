/** The two pictures a banner is made from: the wide one, and the square shown in small places. */
export type BannerFiles = { wide: File; icon: File }
export type BannerUploadOptions = { signal?: AbortSignal; onProgress?: (sent: number) => void }
/** What the server says about a workspace's banner: every address is null without one. */
export type WorkspaceBanner = { bannerUrl: string | null; bannerIconUrl: string | null; bannerPlaceholder: string | null }

export type WorkspaceRole = 'owner' | 'security_admin' | 'reviewer'
export type WorkspaceMemberStatus = 'active' | 'invited' | 'disabled'

export type WorkspaceOption = {
  id: string
  name: string
  /** The workspace's banner image, or null when it has none. */
  bannerUrl: string | null
  /** The banner as a small square, for menus. Missing for pictures saved before there was one. */
  bannerIconUrl?: string | null
  /** A tiny blurred copy of the banner as a data: URL; null for transparent and older pictures. */
  bannerPlaceholder?: string | null
  role: WorkspaceRole
  isDefault: boolean
  /** Active members, or null when the server did not say. */
  memberCount: number | null
  /** Every policy in the workspace, or null when the server did not say. */
  policyCount: number | null
  /** ISO time of the newest policy change, activity entry or member joining; null when none or unknown. */
  lastActivityAt: string | null
  /** False for the owner, who must transfer ownership before leaving. */
  canLeave: boolean
}

export type WorkspaceMember = {
  id: string
  workspaceId: string
  userId: string | null
  email: string
  name: string
  /** The member's profile picture, when they uploaded one. */
  avatarUrl?: string | null
  role: WorkspaceRole
  status: WorkspaceMemberStatus
  isDefault: boolean
  createdAt: string
}

export type WorkspaceJoinCode = {
  id: string
  workspaceId: string
  expiresAt: string
  createdAt: string
  revokedAt: string | null
  codeAvailable: boolean
}

/** A pending invitation for the signed-in account, as listed by `list-invites`. */
export type WorkspaceInvite = {
  inviteId: string
  workspaceId: string
  workspaceName: string
  /** Display name of the admin who sent it, or an empty string when unknown. */
  invitedBy: string
  invitedByAvatarUrl?: string | null
  /** The workspace's banner, shown as its avatar. */
  workspaceBannerUrl?: string | null
  workspaceBannerIconUrl?: string | null
  workspaceBannerPlaceholder?: string | null
  invitedAt: string
}

export type CreatedWorkspaceJoinCode = WorkspaceJoinCode & { code: string }

/** Roles a role change may grant. A second owner only ever appears through transferring ownership. */
export type AssignableRole = Exclude<WorkspaceRole, 'owner'>

export type WorkspaceMemberService = {
  listWorkspaces(user: { id: string; email: string; name: string }): Promise<WorkspaceOption[]>
  listInvites(): Promise<WorkspaceInvite[]>
  acceptInvite(inviteId: string): Promise<string>
  declineInvite(inviteId: string): Promise<void>
  createWorkspace(name: string): Promise<string>
  joinWorkspace(code: string): Promise<string | undefined>
  updateWorkspace(workspaceId: string, name: string): Promise<void>
  deleteWorkspace(workspaceId: string): Promise<void>
  /** Remove only the signed-in member's own membership. The owner is refused. */
  leaveWorkspace(workspaceId: string): Promise<void>
  uploadBanner(workspaceId: string, files: BannerFiles, options?: BannerUploadOptions): Promise<WorkspaceBanner>
  deleteBanner(workspaceId: string): Promise<void>
  listMembers(workspaceId: string): Promise<{ members: WorkspaceMember[]; canManage: boolean }>
  invite(workspaceId: string, email: string): Promise<void>
  listJoinCodes(workspaceId: string): Promise<WorkspaceJoinCode[]>
  createJoinCode(workspaceId: string, expiresInDays: number): Promise<CreatedWorkspaceJoinCode>
  revealJoinCode(workspaceId: string, codeId: string): Promise<string>
  revokeJoinCode(workspaceId: string, codeId: string): Promise<void>
  setRole(workspaceId: string, memberId: string, role: AssignableRole): Promise<void>
  setStatus(workspaceId: string, memberId: string, status: Exclude<WorkspaceMemberStatus, 'invited'>): Promise<void>
  remove(workspaceId: string, memberId: string): Promise<void>
  transferOwnership(workspaceId: string, memberId: string): Promise<void>
}
