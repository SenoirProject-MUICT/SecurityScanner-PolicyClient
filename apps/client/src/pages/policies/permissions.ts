import type { WorkspaceRole } from '@/libs/workspaces/types'

const WRITERS: WorkspaceRole[] = ['owner', 'security_admin']

/**
 * Who may manage a policy from the library: security admins and the owner.
 * Reviewers are strictly read-only.
 */
export function canEditPolicy(role: WorkspaceRole | null | undefined) {
  return role != null && WRITERS.includes(role)
}

export function canDeletePolicy(role: WorkspaceRole | null | undefined) {
  return role != null && WRITERS.includes(role)
}
