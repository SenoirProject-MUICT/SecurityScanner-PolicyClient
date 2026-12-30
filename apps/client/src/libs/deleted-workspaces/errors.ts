export type RestoreErrorKind =
  | 'window_closed'
  | 'revision_conflict'
  | 'already_active'
  | 'not_found'
  | 'invalid_name'
  | 'rate_limited'
  | 'offline'
  | 'generic'

type ErrorLike = { status?: unknown; code?: unknown; message?: unknown }

export function classifyRestoreError(error: unknown): RestoreErrorKind {
  if (!error || typeof error !== 'object') return 'generic'
  const { status, code } = error as ErrorLike
  if (code === 'restore_window_closed' || status === 410) return 'window_closed'
  if (code === 'revision_conflict') return 'revision_conflict'
  if (code === 'already_active') return 'already_active'
  if (code === 'not_found' || status === 404) return 'not_found'
  if (code === 'invalid_name') return 'invalid_name'
  if (code === 'rate_limited' || status === 429) return 'rate_limited'
  if (status === 0) return 'offline'
  return 'generic'
}

export type RestoreErrorMessages = Record<RestoreErrorKind, string>

/** Known failures use fixed copy; an unknown error keeps the server's own sentence. */
export function restoreErrorMessage(kind: RestoreErrorKind, serverMessage: string | undefined, messages: RestoreErrorMessages): string {
  if (kind === 'generic') return serverMessage?.trim() || messages.generic
  return messages[kind]
}
