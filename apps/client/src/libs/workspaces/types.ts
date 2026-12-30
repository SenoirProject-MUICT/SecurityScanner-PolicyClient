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
  /** True when the workspace owner requires two-step sign-in for members. */
  requireMfa?: boolean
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

export type EmailInviteServiceName = 'Brevo' | 'Resend' | 'Amazon SES' | 'Other'
export type EmailInviteDeliveryState = 'none' | 'queued' | 'sending' | 'submitted' | 'failed' | 'cancelled'
export type EmailInviteStatus = 'pending' | 'expired' | 'cancelled' | 'accepted'

export type EmailInviteDelivery = {
  state: EmailInviteDeliveryState
  failureCode: string | null
  updatedAt: string | null
  service?: EmailInviteServiceName | null
}

/** A personal invitation link record owned by a workspace. Never carries the secret token. */
export type EmailInvite = {
  id: string
  workspaceId: string
  email: string
  role: 'reviewer'
  generation: number
  createdAt: string
  expiresAt: string
  status: EmailInviteStatus
  delivery: EmailInviteDelivery
}

export type EmailInvitePage = {
  items: EmailInvite[]
  nextCursor: string | null
}

export type InviteEmailAvailability = {
  state: 'off' | 'available'
  service: EmailInviteServiceName | null
}

export type IssuedEmailInvite = {
  invite: EmailInvite
  inviteUrl: string
}

export type InspectedEmailInvite = {
  role: 'reviewer'
  expiresAt: string
  workspaceName: string
  inviterName: string
  maskedEmail: string
}

export type AcceptedEmailInvite = {
  success: true
  workspaceId: string
}

export type CreatedWorkspaceJoinCode = WorkspaceJoinCode & { code: string }

/** What the server says after moving a workspace to Deleted workspaces for 30 days. */
export type DeletedWorkspaceMove = { deletedAt: string; purgeAfter: string; revision: number }

/** Roles a role change may grant. A second owner only ever appears through transferring ownership. */
export type AssignableRole = Exclude<WorkspaceRole, 'owner'>

export type WorkspaceMemberService = {
  listWorkspaces(user: { id: string; email: string; name: string }): Promise<WorkspaceOption[]>
  createWorkspace(name: string): Promise<string>
  joinWorkspace(code: string): Promise<string | undefined>
  updateWorkspace(workspaceId: string, name: string): Promise<void>
  deleteWorkspace(workspaceId: string, workspaceName?: string): Promise<DeletedWorkspaceMove>
  /** Remove only the signed-in member's own membership. The owner is refused. */
  leaveWorkspace(workspaceId: string): Promise<void>
  uploadBanner(workspaceId: string, files: BannerFiles, options?: BannerUploadOptions): Promise<WorkspaceBanner>
  deleteBanner(workspaceId: string): Promise<void>
  listMembers(workspaceId: string): Promise<{
    members: WorkspaceMember[]
    canManage: boolean
    emailInvites?: EmailInvitePage
    inviteEmail?: InviteEmailAvailability
  }>
  listEmailInvites(workspaceId: string, options?: { cursor?: string | null; limit?: number }): Promise<EmailInvitePage>
  createEmailInvite(workspaceId: string, email: string, delivery: 'email' | 'copy'): Promise<IssuedEmailInvite>
  rotateEmailInvite(workspaceId: string, inviteId: string, delivery: 'email' | 'copy', expectedGeneration: number): Promise<IssuedEmailInvite>
  cancelEmailInvite(workspaceId: string, inviteId: string): Promise<void>
  inspectEmailInvite(token: string): Promise<InspectedEmailInvite>
  acceptEmailInvite(token: string): Promise<AcceptedEmailInvite>
  listJoinCodes(workspaceId: string): Promise<WorkspaceJoinCode[]>
  createJoinCode(workspaceId: string, expiresInDays: number): Promise<CreatedWorkspaceJoinCode>
  revealJoinCode(workspaceId: string, codeId: string): Promise<string>
  revokeJoinCode(workspaceId: string, codeId: string): Promise<void>
  setRole(workspaceId: string, memberId: string, role: AssignableRole): Promise<void>
  setStatus(workspaceId: string, memberId: string, status: Exclude<WorkspaceMemberStatus, 'invited'>): Promise<void>
  remove(workspaceId: string, memberId: string): Promise<void>
  transferOwnership(workspaceId: string, memberId: string): Promise<void>
}
