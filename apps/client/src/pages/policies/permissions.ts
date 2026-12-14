import type { WorkspaceRole } from '@/libs/workspaces/types'

/**
 * Who may manage a policy from the library. Today only workspace admins do; the upcoming
 * Owner / Security admin / Member roles will change these two functions, not their callers.
 */
export function canEditPolicy(role: WorkspaceRole | null | undefined) {
  return role === 'admin'
}

export function canDeletePolicy(role: WorkspaceRole | null | undefined) {
  return role === 'admin'
}
