import type { WorkspaceRole } from './types'

/**
 * Who may do what in a workspace, mirroring the server's `core/permissions.py`:
 *
 * - `owner`: the one person who owns the workspace. Workspace settings, members,
 *   invites, join codes, role changes, the GitHub connection, and the danger
 *   zone (delete, transfer ownership) are theirs alone.
 * - `security_admin`: manages the workspace's content — policies, labels and
 *   pull requests — but never sees Workspace settings or member management.
 * - `reviewer`: reads everything, changes nothing.
 *
 * Every role check in the client funnels through these pure functions, so no
 * inline `role ===` comparison drifts from the server's rules.
 */

const WRITERS: readonly WorkspaceRole[] = ['owner', 'security_admin']

/** Display names, in the one place the client shows a role. */
export const roleLabels: Record<WorkspaceRole, string> = {
  owner: 'Owner',
  security_admin: 'Security admin',
  reviewer: 'Reviewer',
}

function isOwner(role: WorkspaceRole | null | undefined): boolean {
  return role === 'owner'
}

function isWriter(role: WorkspaceRole | null | undefined): boolean {
  return role != null && WRITERS.includes(role)
}

/** Any active member may read; a null role means "not a member of this workspace". */
export function canRead(role: WorkspaceRole | null | undefined): boolean {
  return role != null
}

/** Whether a membership row is the workspace's owner — the one row no role change may touch. */
export function isWorkspaceOwner(role: WorkspaceRole | null | undefined): boolean {
  return isOwner(role)
}

/** Workspace settings and everything administered from it: owner only. */
export function canViewWorkspaceSettings(role: WorkspaceRole | null | undefined): boolean {
  return isOwner(role)
}

/** Inviting, removing, deactivating members: owner only. */
export function canManageMembers(role: WorkspaceRole | null | undefined): boolean {
  return isOwner(role)
}

/** Promoting to security admin or demoting to reviewer: owner only, and only those two roles. */
export function canChangeRoles(role: WorkspaceRole | null | undefined): boolean {
  return isOwner(role)
}

/** Connecting the GitHub App to a workspace: owner only. */
export function canConnectGitHub(role: WorkspaceRole | null | undefined): boolean {
  return isOwner(role)
}

/** Deleting the workspace: owner only, from the Danger zone. */
export function canDeleteWorkspace(role: WorkspaceRole | null | undefined): boolean {
  return isOwner(role)
}

/** Handing the workspace to an active security admin: owner only, from the Danger zone. */
export function canTransferOwnership(role: WorkspaceRole | null | undefined): boolean {
  return isOwner(role)
}

/**
 * Starting an app update. Not one of the workspace rules: the server also
 * requires installation-level authority, which defaults to the first
 * workspace's owner, so the notice stays owner-only as it is today.
 */
export function canManageAppUpdates(role: WorkspaceRole | null | undefined): boolean {
  return isOwner(role)
}

/** Creating a policy, by hand or with the assistant: security admins and the owner. */
export function canCreatePolicy(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Editing a policy: security admins and the owner. */
export function canWritePolicies(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Removing a policy: security admins and the owner. */
export function canDeletePolicies(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Publish, submit, approve, reject, turn on and off: security admins and the owner. */
export function canChangePolicyStatus(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Creating, renaming and deleting labels: security admins and the owner. */
export function canWriteLabels(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Merging, closing and reopening pull requests: security admins and the owner. */
export function canActOnPullRequests(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Drafting with AI, which saves a policy: security admins and the owner. */
export function canDraftWithAI(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Creating, viewing and revoking workspace API keys: security admins and the owner. */
export function canManageApiKeys(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Taking, reassigning and deciding security reviews, and reading the risk types: security admins and the owner. */
export function canReviewScans(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Adding and removing the workspace's risk types: owner only. */
export function canManageRiskTypes(role: WorkspaceRole | null | undefined): boolean {
  return isOwner(role)
}

/** Opening the scanner setup pull request for a repository: security admins and the owner. */
export function canSetUpScanner(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Training samples, download history and retention settings are restricted to workspace administrators. */
export function canAccessTrainingData(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Reading and downloading the audit log: security admins and the owner, as the server allows. */
export function canReadAuditLog(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}

/** Exporting workspace policies to a Markdown file: security admins and the owner. */
export function canExportPolicies(role: WorkspaceRole | null | undefined): boolean {
  return isWriter(role)
}
