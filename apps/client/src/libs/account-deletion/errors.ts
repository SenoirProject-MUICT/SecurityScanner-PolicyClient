import type { AccountDeletionBlocker } from './types.ts'

const TOTP_PATTERN = /^\d{6}$/
const BACKUP_CODE_PATTERN = /^[A-Z0-9]{2,}(?:-[A-Z0-9]{2,}){1,2}$/i
const WORKSPACE_STATES = new Set(['active', 'deleted', 'purging'])

/** Validates the blocker list from either the preview answer or a 409 body. */
export function parseDeletionBlockers(value: unknown): AccountDeletionBlocker[] {
  if (!Array.isArray(value)) return []
  const blockers: AccountDeletionBlocker[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    if (row.kind === 'platform_owner') {
      blockers.push({ kind: 'platform_owner' })
      continue
    }
    if (row.kind !== 'workspace_owner' || typeof row.workspaceId !== 'string' || !row.workspaceId) continue
    const state = typeof row.state === 'string' && WORKSPACE_STATES.has(row.state)
      ? (row.state as 'active' | 'deleted' | 'purging')
      : null
    blockers.push({
      kind: 'workspace_owner',
      workspaceId: row.workspaceId,
      name: typeof row.name === 'string' && row.name ? row.name : null,
      state,
    })
  }
  return blockers
}

export type AccountDeletionFailureKind =
  | 'password'
  | 'mfa_required'
  | 'mfa_invalid'
  | 'blockers'
  | 'revision'
  | 'in_progress'
  | 'rate_limited'
  | 'generic'

export type AccountDeletionFailure = {
  kind: AccountDeletionFailureKind
  message?: string
  blockers?: AccountDeletionBlocker[]
  revision?: number
}

type ErrorLike = {
  status?: unknown
  code?: unknown
  message?: unknown
  body?: unknown
}

/** Turns a server or transport answer into the step the dialog should take next. */
export function classifyAccountDeletionError(error: unknown): AccountDeletionFailure {
  if (!error || typeof error !== 'object') return { kind: 'generic' }
  const { status, code, message, body } = error as ErrorLike
  const text = typeof message === 'string' && message.trim() ? message.trim() : undefined
  if (code === 'current_password_incorrect' || status === 400) return { kind: 'password', message: text }
  if (code === 'proof_required') return { kind: 'mfa_required', message: text }
  if (code === 'mfa_code_invalid' || status === 422) return { kind: 'mfa_invalid', message: text }
  if (code === 'owner_transfer_required') {
    const row = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    return {
      kind: 'blockers',
      message: text,
      blockers: parseDeletionBlockers(row.blockers),
      revision: typeof row.revision === 'number' ? row.revision : undefined,
    }
  }
  if (code === 'revision_conflict') return { kind: 'revision', message: text }
  if (code === 'deletion_in_progress' || status === 409 && text?.toLowerCase().includes('already being deleted')) return { kind: 'in_progress', message: text }
  if (code === 'rate_limited' || status === 429) return { kind: 'rate_limited', message: text }
  return { kind: 'generic', message: text }
}

export function isTotpCode(value: string): boolean {
  return TOTP_PATTERN.test(value.trim())
}

/** A backup code is recognised only so the dialog can say it cannot authorize deletion. */
export function looksLikeBackupCode(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || TOTP_PATTERN.test(trimmed)) return false
  return BACKUP_CODE_PATTERN.test(trimmed)
}
