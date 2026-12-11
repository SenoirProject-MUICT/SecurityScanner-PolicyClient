import { ApiError } from '@/libs/api/client'

export class WorkspaceAccessDeniedError extends Error {
  constructor(message = 'Your workspace access is disabled. Contact a workspace administrator.') {
    super(message)
    this.name = 'WorkspaceAccessDeniedError'
  }
}

const ACCESS_LOST_403_PATTERN = /not an active member|workspace access is disabled|do not have access/i
const ACCESS_LOST_404_PATTERN = /workspace.*not found|workspace could not be found/i
const MOCK_ACCESS_LOST_PATTERN = /not an active member of this workspace|workspace access is disabled|workspace not found or you do not have access|this workspace could not be found/i

export function isWorkspaceAccessLostError(error: unknown): boolean {
  if (error instanceof WorkspaceAccessDeniedError) return true
  if (error instanceof ApiError) {
    if (error.status === 403) return ACCESS_LOST_403_PATTERN.test(error.message)
    if (error.status === 404) return ACCESS_LOST_404_PATTERN.test(error.message)
    return false
  }
  return error instanceof Error && MOCK_ACCESS_LOST_PATTERN.test(error.message)
}
