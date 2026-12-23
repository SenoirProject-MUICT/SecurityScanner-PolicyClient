import { ApiError } from '@/libs/api/client'
import type { GithubCallbackReason } from './callback'

/** The state that explains why linking an account failed; null when only the server's own words do. */
export function linkFailureReason(cause: unknown): GithubCallbackReason | null {
  if (!(cause instanceof ApiError)) return 'github_error'
  if (cause.status === 410) return 'expired_state'
  if (cause.status === 403) return 'installation_not_accessible'
  if (cause.status === 409) return cause.message.includes('another workspace') ? 'already_connected' : null
  return 'github_error'
}
