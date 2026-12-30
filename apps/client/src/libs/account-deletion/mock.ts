import { ApiError } from '@/libs/api/client'
import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import type {
  AccountDeletionAcceptInput,
  AccountDeletionAccepted,
  AccountDeletionBlocker,
  AccountDeletionConfirmation,
  AccountDeletionConfirmInput,
  AccountDeletionPreview,
  AccountDeletionService,
  AccountDeletionState,
} from './types'

/*
 * Mock-only switches (localStorage), used by the browser tests:
 *   zentra.mock.account-deletion.mfa        '1' requires a 6-digit code (123456); 'blocked' requires one and then still answers proof_required
 *   zentra.mock.account-deletion.status     'deleting' | 'delayed' | 'deleted' | 'lost'
 *   zentra.mock.account-deletion.fail       'password' | 'revision' | 'blockers' | 'rate'
 *   zentra.mock.account-deletion.acceptFail 'blockers' | 'revision' | 'proof' | 'in_progress'
 *   zentra.mock.account-deletion.inProgress '1' makes preview answer 409 deletion_in_progress
 */
const AUTH_STORE = 'policy-desk.mock-auth.v1'
const WORKSPACE_STORE = 'policy-desk.mock-workspaces.v1'
const KEY_STORE = 'policy-desk.integration-metadata.v1'
const PLATFORM_OWNER_KEY = 'zentra.mock.setup.owner'
const MFA_KEY = 'zentra.mock.account-deletion.mfa'
const STATUS_KEY = 'zentra.mock.account-deletion.status'
const FAIL_KEY = 'zentra.mock.account-deletion.fail'
const ACCEPT_FAIL_KEY = 'zentra.mock.account-deletion.acceptFail'
const IN_PROGRESS_KEY = 'zentra.mock.account-deletion.inProgress'
const CONFIRMATION_TTL_MS = 10 * 60 * 1000
const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000

type MockUser = { id: string; email: string; name: string }
type StoredWorkspace = { id: string; name: string; lifecycleState?: string }
type StoredMember = { workspaceId: string; userId: string | null; role: string; status: string }
type StoredKey = { createdBy?: string | null; revokedAt?: string | null; expiresAt?: string }

const confirmations = new Map<string, { userId: string; revision: number; expiresAt: number }>()
const jobs = new Map<string, { userId: string; expiresAt: number }>()

function readUser(): MockUser | null {
  try {
    const raw = window.localStorage.getItem(AUTH_STORE)
    return raw ? (JSON.parse(raw) as MockUser) : null
  } catch {
    return null
  }
}

function readWorkspaces(): { workspaces: StoredWorkspace[]; members: StoredMember[] } {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(WORKSPACE_STORE) ?? '{}') as { workspaces?: StoredWorkspace[]; members?: StoredMember[] }
    return { workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces : [], members: Array.isArray(parsed.members) ? parsed.members : [] }
  } catch {
    return { workspaces: [], members: [] }
  }
}

function readKeys(): StoredKey[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY_STORE) ?? '[]')
    return Array.isArray(parsed) ? (parsed as StoredKey[]) : []
  } catch {
    return []
  }
}

function storageGet(key: string): string | null {
  try { return window.localStorage.getItem(key) } catch { return null }
}

function hex(bytes = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (value) => value.toString(16).padStart(2, '0')).join('')
}

function revisionOf(userId: string, blockers: AccountDeletionBlocker[], keyCount: number, workspaceCount: number, data: { workspaces: StoredWorkspace[]; members: StoredMember[] }) {
  const signature = data.members
    .filter((member) => member.userId === userId)
    .map((member) => `${member.workspaceId}:${member.role}:${member.status}`)
    .sort()
    .join(',')
  const text = `${userId}|${JSON.stringify(blockers)}|${keyCount}|${workspaceCount}|${signature}`
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) + 1
}

function previewData(userId: string): AccountDeletionPreview {
  const data = readWorkspaces()
  const blockers: AccountDeletionBlocker[] = []
  if (storageGet(PLATFORM_OWNER_KEY) === userId) blockers.push({ kind: 'platform_owner' })
  for (const member of data.members) {
    if (member.userId !== userId || member.role !== 'owner' || member.status !== 'active') continue
    const workspace = data.workspaces.find((item) => item.id === member.workspaceId)
    if (!workspace) continue
    const state = workspace.lifecycleState === 'deleted' ? 'deleted' : workspace.lifecycleState === 'purging' ? 'purging' : 'active'
    blockers.push({ kind: 'workspace_owner', workspaceId: workspace.id, name: workspace.name, state })
  }
  const nowMs = Date.now()
  const affectedKeyCount = readKeys().filter((key) => key.createdBy === userId && !key.revokedAt && (!key.expiresAt || Date.parse(key.expiresAt) > nowMs)).length
  const affectedWorkspaceCount = new Set(data.members.filter((member) => member.userId === userId).map((member) => member.workspaceId)).size
  return {
    canDelete: blockers.length === 0,
    blockers,
    affectedKeyCount,
    affectedWorkspaceCount,
    revision: revisionOf(userId, blockers, affectedKeyCount, affectedWorkspaceCount, data),
  }
}

function apiError(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return new ApiError(message, status, { code, body: { code, detail: message, ...extra } })
}

function blockDeletion(preview: AccountDeletionPreview) {
  return apiError(409, 'owner_transfer_required', 'Transfer platform and workspace ownership before deleting your account.', {
    blockers: preview.blockers,
    revision: preview.revision,
  })
}

function requireUser() {
  const user = readUser()
  if (!user) throw new ApiError('Your session has ended. Sign in again.', 401)
  return user
}

function configuredFailure() {
  return storageGet(FAIL_KEY)
}

export const mockAccountDeletionService: AccountDeletionService = {
  async preview() {
    await simulateMockLoading('account-deletion-preview')
    failMockRequest('account-deletion-preview')
    const user = requireUser()
    if (storageGet(IN_PROGRESS_KEY) === '1') {
      throw apiError(409, 'deletion_in_progress', 'This account is already being deleted.')
    }
    return previewData(user.id)
  },

  async confirm(input: AccountDeletionConfirmInput): Promise<AccountDeletionConfirmation> {
    await simulateMockLoading('account-deletion-confirm')
    failMockRequest('account-deletion-confirm')
    const user = requireUser()
    if (!input.currentPassword.trim()) throw apiError(400, 'current_password_incorrect', 'Current password is incorrect.')
    const failure = configuredFailure()
    if (failure === 'password') throw apiError(400, 'current_password_incorrect', 'Current password is incorrect.')
    if (failure === 'rate') throw apiError(429, 'rate_limited', 'Too many attempts. Try again later.')
    if (failure === 'revision') throw apiError(409, 'revision_conflict', 'Your account details changed before deletion could be confirmed. Refresh and try again.')

    const mfaMode = storageGet(MFA_KEY)
    if (mfaMode === '1' || mfaMode === 'blocked') {
      if (!input.totpCode) throw apiError(403, 'proof_required', 'Two-step verification is required before deleting this account.')
      if (!/^\d{6}$/.test(input.totpCode.trim())) throw apiError(422, 'mfa_code_invalid', 'Enter a valid 6-digit verification code.')
      // The merged backend fails closed for MFA-enrolled accounts even when a code is supplied.
      if (mfaMode === 'blocked') throw apiError(403, 'proof_required', 'Two-step verification is required before deleting this account.')
      if (input.totpCode.trim() !== '123456') throw apiError(422, 'mfa_code_invalid', 'Invalid verification code.')
    }

    const preview = previewData(user.id)
    if (failure === 'blockers' || preview.blockers.length > 0) throw blockDeletion(preview)
    if (input.revision !== preview.revision) {
      throw apiError(409, 'revision_conflict', 'Your account details changed before deletion could be confirmed. Refresh and try again.')
    }
    const confirmationToken = hex()
    const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MS).toISOString()
    confirmations.set(confirmationToken, { userId: user.id, revision: input.revision, expiresAt: Date.parse(expiresAt) })
    return { confirmationToken, expiresAt }
  },

  async accept(input: AccountDeletionAcceptInput): Promise<AccountDeletionAccepted> {
    await simulateMockLoading('account-deletion-accept')
    failMockRequest('account-deletion-accept')
    const user = requireUser()
    const acceptFail = storageGet(ACCEPT_FAIL_KEY)
    if (acceptFail === 'proof') throw apiError(403, 'proof_required', 'Confirm your password again before deleting your account.')
    if (acceptFail === 'revision') throw apiError(409, 'revision_conflict', 'Your account details changed before it could be deleted. Refresh and try again.')
    if (acceptFail === 'in_progress') throw apiError(409, 'deletion_in_progress', 'This account is already being deleted.')
    const preview = previewData(user.id)
    if (acceptFail === 'blockers' || preview.blockers.length > 0) throw blockDeletion(preview)
    if (input.typedConfirmation !== 'DELETE') throw apiError(422, 'validation_error', 'Type DELETE to confirm.')
    const confirmation = confirmations.get(input.confirmationToken)
    if (!confirmation || confirmation.userId !== user.id || confirmation.expiresAt <= Date.now()) {
      throw apiError(403, 'proof_required', 'Confirm your password again before deleting your account.')
    }
    if (input.revision !== preview.revision || confirmation.revision !== preview.revision) {
      throw apiError(409, 'revision_conflict', 'Your account details changed before it could be deleted. Refresh and try again.')
    }
    confirmations.delete(input.confirmationToken)
    const statusToken = hex()
    const expiresAt = new Date(Date.now() + RECEIPT_TTL_MS).toISOString()
    jobs.set(statusToken, { userId: user.id, expiresAt: Date.parse(expiresAt) })
    // Clear the data the account owns right away, as the server's cutoff does.
    try {
      const keys = readKeys().map((key) => key.createdBy === user.id ? { ...key, revokedAt: new Date().toISOString() } : key)
      window.localStorage.setItem(KEY_STORE, JSON.stringify(keys))
    } catch { /* storage full or unavailable */ }
    const data = readWorkspaces()
    const remainingMembers = data.members.filter((member) => member.userId !== user.id)
    try { window.localStorage.setItem(WORKSPACE_STORE, JSON.stringify({ ...data, members: remainingMembers })) } catch { /* ignored */ }
    return { state: 'deleting', statusToken, expiresAt }
  },

  async status(statusToken: string): Promise<AccountDeletionState> {
    await simulateMockLoading('account-deletion-status')
    failMockRequest('account-deletion-status')
    const mode = storageGet(STATUS_KEY)
    if (mode === 'lost') throw apiError(404, 'receipt_unavailable', 'This status receipt is unavailable.')
    const job = jobs.get(statusToken)
    if (!job || job.expiresAt <= Date.now()) throw apiError(404, 'receipt_unavailable', 'This status receipt is unavailable.')
    if (mode === 'deleting' || mode === 'delayed' || mode === 'deleted') return mode
    return 'deleted'
  },
}
