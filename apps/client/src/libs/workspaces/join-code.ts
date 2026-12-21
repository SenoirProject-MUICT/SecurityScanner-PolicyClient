import { ApiError } from '@/libs/api/client'

const BODY_LENGTH = 24

/** "pd 7f3a o9c1…" -> "PD-7F3A-09C1-…". Keeps a lone "P" so typing "PD" by hand works. */
export function formatJoinCode(raw: string): string {
  let s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (s === '' || s === 'P') return s
  if (s.startsWith('PD')) s = s.slice(2)
  // O, I and L are not hex digits, so reading them as 0, 1 and 1 is safe.
  s = s.replace(/O/g, '0').replace(/[IL]/g, '1')
  return `PD-${(s.match(/.{1,4}/g) ?? []).join('-')}`
}

export type JoinCodeProblem = 'empty' | 'short' | 'characters' | 'long' | null

export function checkJoinCode(formatted: string): JoinCodeProblem {
  const body = formatted.replace(/^PD-?/, '').replace(/-/g, '')
  if (!formatted) return 'empty'
  if (/[^0-9A-F]/.test(body)) return 'characters'
  if (body.length < BODY_LENGTH) return 'short'
  if (body.length > BODY_LENGTH) return 'long'
  return null
}

export type JoinErrorKind = 'not-working' | 'already-member' | 'access-off' | 'invalid' | 'network'

/** The HTTP status when the error has one; otherwise the backend's wording (the mock client throws plain errors too). */
export function joinErrorKind(error: unknown): JoinErrorKind {
  if (error instanceof ApiError) {
    if (error.status === 404) return 'not-working'
    if (error.status === 409) return 'already-member'
    if (error.status === 403) return 'access-off'
    if (error.status === 422) return 'invalid'
    return 'network'
  }
  const message = error instanceof Error ? error.message : ''
  if (/invalid or has expired/i.test(message)) return 'not-working'
  if (/already belong/i.test(message)) return 'already-member'
  if (/access to this workspace is disabled/i.test(message)) return 'access-off'
  if (/valid workspace join code/i.test(message)) return 'invalid'
  return 'network'
}

/** The workspace a 409 "already a member" answer names, when the server said which. */
export function alreadyMemberWorkspaceId(error: unknown): string | undefined {
  return error instanceof ApiError ? error.workspaceId : undefined
}
