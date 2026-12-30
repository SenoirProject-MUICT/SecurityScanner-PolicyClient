import { ApiError } from '@/libs/api/client'
import { simulateMockLoading } from '@/libs/mock-delay'
import type { AuthUser } from '@/libs/auth/types'
import type { TwoStepService } from './api'
import type {
  CreateRecoveryInput,
  MfaActionConfirmation,
  MfaConfirmationAction,
  MfaEnrollmentStart,
  MfaHelpReceipt,
  MfaMethod,
  MfaStatus,
  RecoveryLookupResult,
  RecoveryRequestItem,
  RecoveryRequestState,
  WorkspaceMfaSetting,
} from './types'

const MFA_KEY = 'zentra.mock.mfa.status'
const MFA_ERROR_KEY = 'zentra.mock.mfa.error'
const MFA_WS_KEY = 'zentra.mock.mfa.workspaces'
const MFA_RECOVERY_KEY = 'zentra.mock.mfa.recovery'
const MFA_SUPPORT_KEY = 'zentra.mock.mfa.supportContact'
const AUTH_STORAGE_KEY = 'policy-desk.mock-auth.v1'
const FLAGS_KEY = 'zentra.mock.platform.flags'
const OWNER_KEY = 'zentra.mock.setup.owner'

const DEFAULT_BACKUP_CODES = (round = 0) =>
  Array.from({ length: 10 }, (_, i) => `DEMO-${String(2831 + i * 471 + round * 11).slice(-4)}-${String.fromCharCode(65 + i)}Z`)

const MOCK_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DP'
const DEFAULT_STATUS: MfaStatus = {
  enrolled: false,
  hasPending: false,
  mustReEnroll: false,
  backupCodesRemaining: 0,
  setupAllowed: true,
  requiredByPlatform: false,
  requiredByWorkspace: false,
  blockedWorkspaceIds: [],
  enabledAt: null,
  verifiedAt: null,
  backupCodesGeneratedAt: null,
  revision: 1,
  pendingRecovery: null,
}

let mockRound = 0
let mockPendingEnrollment: { id: string; secret: string; expiresAt: string } | null = null
let mockBackupCodes: string[] = DEFAULT_BACKUP_CODES(0)
let mockPendingUser: AuthUser | null = null
// Mutated mock MFA state stays strictly in memory (seeded once from localStorage for E2E fixtures).
let mockStatusState: MfaStatus | null = null
let mockWorkspaceMfaState: Record<string, boolean> | null = null
let mockRecoveryState: RecoveryRequestItem[] | null = null

export function setMockPendingUser(user: AuthUser | null): void {
  mockPendingUser = user
}

function hexToken(seed: string): string {
  let out = ''
  for (let i = 0; i < 64; i += 1) {
    out += ((seed.charCodeAt(i % seed.length) + i * 7) % 16).toString(16)
  }
  return out
}

function readMockUser(): AuthUser | null {
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY)
    return raw ? (JSON.parse(raw) as AuthUser) : null
  } catch {
    return null
  }
}

function writeMockUser(user: AuthUser): void {
  window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
    id: user.id,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
  }))
  window.dispatchEvent(new CustomEvent('policy-desk:auth', { detail: user }))
}

function readFlags(): Record<string, boolean | { enabled?: boolean }> {
  try {
    const raw = window.localStorage.getItem(FLAGS_KEY)
    return raw ? (JSON.parse(raw) as Record<string, boolean | { enabled?: boolean }>) : {}
  } catch {
    return {}
  }
}

function readSetupAllowed(): boolean {
  const flags = readFlags()
  const flag = flags.twoStepSignIn
  if (flag === false) return false
  if (typeof flag === 'object' && flag !== null && flag.enabled === false) return false
  return true
}

function readWorkspaceMfaMap(): Record<string, boolean> {
  if (mockWorkspaceMfaState === null) {
    try {
      const raw = window.localStorage.getItem(MFA_WS_KEY)
      mockWorkspaceMfaState = raw ? (JSON.parse(raw) as Record<string, boolean>) : {}
    } catch {
      mockWorkspaceMfaState = {}
    }
  }
  return mockWorkspaceMfaState
}

function saveWorkspaceMfaMap(map: Record<string, boolean>): void {
  mockWorkspaceMfaState = { ...map }
}

function readRecoveryList(): RecoveryRequestItem[] {
  if (mockRecoveryState === null) {
    try {
      const raw = window.localStorage.getItem(MFA_RECOVERY_KEY)
      mockRecoveryState = raw ? (JSON.parse(raw) as RecoveryRequestItem[]) : []
    } catch {
      mockRecoveryState = []
    }
  }
  return mockRecoveryState
}

function saveRecoveryList(items: RecoveryRequestItem[]): void {
  mockRecoveryState = [...items]
}

function readStatus(): MfaStatus {
  if (mockStatusState === null) {
    let stored: Partial<MfaStatus> = {}
    try {
      const raw = window.localStorage.getItem(MFA_KEY)
      if (raw) stored = JSON.parse(raw) as Partial<MfaStatus>
    } catch {
      stored = {}
    }
    const list = readRecoveryList()
    const user = readMockUser()
    const active = list.find(
      (item) => (item.state === 'scheduled' || item.state === 'applying') && (!user || item.targetUserId === user.id || item.targetUserId === 'mock-target-user'),
    )
    const pendingRecovery = stored.pendingRecovery !== undefined
      ? stored.pendingRecovery
      : active
        ? {
            id: active.id,
            referenceCode: active.referenceCode,
            state: active.state,
            requestedAt: active.requestedAt,
            completesAt: active.completesAt,
            revision: active.revision,
          }
        : null

    mockStatusState = {
      ...DEFAULT_STATUS,
      ...stored,
      setupAllowed: stored.setupAllowed ?? readSetupAllowed(),
      pendingRecovery,
    }
  }
  return mockStatusState
}

function saveStatus(next: MfaStatus): MfaStatus {
  mockStatusState = { ...next }
  return mockStatusState
}

function throwInjectedError(scope?: string): void {
  const err = window.localStorage.getItem(MFA_ERROR_KEY)
  if (!err) return
  if (scope && err !== scope && !['load', 'https', '500', '403', '429'].includes(err)) return
  if (err === 'https') throw new ApiError('Open Zentra over HTTPS to continue.', 403, { code: 'https_required' })
  if (err === '403') throw new ApiError('You don’t have permission to do this.', 403, { code: 'forbidden' })
  if (err === '429') throw new ApiError('Too many attempts. Try again later.', 429, { code: 'rate_limited', retryAfterSeconds: 900 })
  if (err === 'conflict') throw new ApiError('Two-step sign-in settings changed. Verify again and retry.', 409, { code: 'revision_conflict' })
  if (err === 'load' || err === '500') throw new ApiError('Couldn’t check your sign-in settings.', 503, { code: 'temporarily_unavailable' })
}

function verifyMockCode(code: string, method: MfaMethod = 'totp'): boolean {
  const normalized = code.trim().toUpperCase()
  if (method === 'backup_code') {
    if (normalized === 'DEMO-2831-AZ' || mockBackupCodes.includes(normalized)) {
      mockBackupCodes = mockBackupCodes.filter((item) => item !== normalized)
      return true
    }
    return false
  }
  return normalized.replace(/\D/g, '') === '123456'
}

export const mockTwoStepService: TwoStepService = {
  async getStatus(): Promise<MfaStatus> {
    await simulateMockLoading('mfa-status')
    throwInjectedError('load')
    return readStatus()
  },

  async createConfirmation(input: {
    action: MfaConfirmationAction
    currentPassword: string
    code?: string
    method?: MfaMethod
  }): Promise<MfaActionConfirmation> {
    await simulateMockLoading('mfa-confirm')
    if (window.localStorage.getItem(MFA_ERROR_KEY) === 'https') throwInjectedError('https')
    if (input.currentPassword === 'wrong' || input.currentPassword.length < 4) {
      throw new ApiError('Current password is incorrect.', 400, { code: 'current_password_incorrect' })
    }
    const status = readStatus()
    if (status.enrolled) {
      if (!input.code) throw new ApiError('Enter your authenticator code to continue.', 403, { code: 'proof_required' })
      if (!verifyMockCode(input.code, input.method ?? 'totp')) {
        throw new ApiError('Invalid verification code.', 422, { code: 'mfa_code_invalid' })
      }
    }
    return {
      confirmationToken: hexToken(`conf-${input.action}-${Date.now()}`),
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    }
  },

  async startEnrollment(confirmationToken?: string): Promise<MfaEnrollmentStart> {
    await simulateMockLoading('mfa-enroll')
    if (window.localStorage.getItem(MFA_ERROR_KEY) === 'https') throwInjectedError('https')
    const status = readStatus()
    if (!status.enrolled && !status.mustReEnroll && !status.requiredByPlatform && !status.setupAllowed) {
      throw new ApiError('New two-step sign-in setup is closed.', 409, { code: 'setup_closed' })
    }
    if (status.enrolled && !confirmationToken) {
      throw new ApiError('Confirm your identity to replace your authenticator.', 403, { code: 'proof_required' })
    }
    const user = readMockUser()
    const email = encodeURIComponent(user?.email ?? 'alex@zentra.demo')
    const id = crypto.randomUUID?.() ?? `enroll-${Date.now()}`
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString()
    mockPendingEnrollment = { id, secret: MOCK_SECRET, expiresAt }
    return {
      enrollmentId: id,
      secret: MOCK_SECRET,
      otpauthUri: `otpauth://totp/Zentra:${email}?secret=${MOCK_SECRET}&issuer=Zentra`,
      expiresAt,
    }
  },

  async confirmEnrollment(_enrollmentId: string, code: string) {
    await simulateMockLoading('mfa-enroll-confirm')
    if (!verifyMockCode(code, 'totp')) {
      throw new ApiError('Invalid verification code.', 422, { code: 'mfa_code_invalid' })
    }
    mockRound += 1
    mockBackupCodes = DEFAULT_BACKUP_CODES(mockRound)
    const status = readStatus()
    const now = new Date().toISOString()
    const next = saveStatus({
      ...status,
      enrolled: true,
      hasPending: false,
      mustReEnroll: false,
      blockedWorkspaceIds: [],
      backupCodesRemaining: mockBackupCodes.length,
      enabledAt: status.enabledAt ?? now,
      verifiedAt: now,
      backupCodesGeneratedAt: now,
      revision: status.revision + 1,
    })
    mockPendingEnrollment = null
    return {
      enabled: true as const,
      backupCodes: mockBackupCodes,
      backupCodesRemaining: mockBackupCodes.length,
      revision: next.revision,
    }
  },

  async verifyStepUp(code: string, method: MfaMethod = 'totp') {
    await simulateMockLoading('mfa-verify')
    if (!verifyMockCode(code, method)) {
      throw new ApiError('Invalid verification code.', 422, { code: 'mfa_code_invalid' })
    }
    return {
      verified: true,
      method,
      ...(method === 'backup_code' ? { remainingBackupCodes: mockBackupCodes.length } : {}),
    }
  },

  async regenerateBackupCodes(proof: { code?: string; confirmationToken?: string }) {
    await simulateMockLoading('mfa-backup-codes')
    if (window.localStorage.getItem(MFA_ERROR_KEY) === 'conflict') throwInjectedError('conflict')
    if (!proof.confirmationToken && (!proof.code || !verifyMockCode(proof.code, 'totp'))) {
      throw new ApiError('Invalid verification code.', 422, { code: 'mfa_code_invalid' })
    }
    mockRound += 1
    mockBackupCodes = DEFAULT_BACKUP_CODES(mockRound)
    const status = readStatus()
    saveStatus({
      ...status,
      backupCodesRemaining: mockBackupCodes.length,
      backupCodesGeneratedAt: new Date().toISOString(),
      revision: status.revision + 1,
    })
    return { backupCodes: mockBackupCodes, backupCodesRemaining: mockBackupCodes.length }
  },

  async disable(proof: { code?: string; confirmationToken?: string }) {
    await simulateMockLoading('mfa-disable')
    if (window.localStorage.getItem(MFA_ERROR_KEY) === 'conflict') throwInjectedError('conflict')
    const status = readStatus()
    if (status.requiredByWorkspace) {
      throw new ApiError('Two-step sign-in is required by one of your workspaces.', 409, { code: 'mfa_required_by_workspace' })
    }
    if (status.requiredByPlatform) {
      throw new ApiError('Two-step sign-in is required for your role on this installation.', 409, { code: 'mfa_required_by_platform' })
    }
    if (!proof.confirmationToken && (!proof.code || !verifyMockCode(proof.code, 'totp'))) {
      throw new ApiError('Invalid verification code.', 422, { code: 'mfa_code_invalid' })
    }
    saveStatus({
      ...status,
      enrolled: false,
      backupCodesRemaining: 0,
      enabledAt: null,
      verifiedAt: null,
      backupCodesGeneratedAt: null,
      revision: status.revision + 1,
    })
    window.localStorage.removeItem(AUTH_STORAGE_KEY)
    window.dispatchEvent(new CustomEvent('policy-desk:auth', { detail: null }))
  },

  async cancelOwnRecovery(input: { caseId: string; revision?: number; reason?: string }) {
    await simulateMockLoading('mfa-recovery-cancel')
    const list = readRecoveryList()
    const match = list.find((item) => item.id === input.caseId)
    if (match) {
      if (match.state === 'applying') {
        throw new ApiError('This reset is already taking effect and cannot be cancelled.', 409, { code: 'reset_already_applying' })
      }
      if (input.revision && match.revision !== input.revision) {
        throw new ApiError('This request changed. Reload and try again.', 409, { code: 'revision_conflict' })
      }
      match.state = 'cancelled'
      match.cancelledAt = new Date().toISOString()
      match.revision += 1
      saveRecoveryList(list)
    }
    const status = readStatus()
    saveStatus({ ...status, pendingRecovery: null })
  },

  async verifyPendingSignIn(_pendingToken: string, code: string, method: MfaMethod = 'totp') {
    await simulateMockLoading('mfa-pending-verify')
    const err = window.localStorage.getItem(MFA_ERROR_KEY)
    if (err === 'expired') throw new ApiError('Sign in again to continue.', 401, { code: 'mfa_pending_invalid' })
    if (err === '429') throwInjectedError('429')
    if (!verifyMockCode(code, method)) {
      throw new ApiError('Invalid verification code.', 422, { code: 'mfa_code_invalid' })
    }
    const pendingUser = mockPendingUser ?? {
      id: 'mock-demo-user',
      email: 'alex@zentra.demo',
      name: 'Alex Morgan',
      avatarUrl: null,
    }
    mockPendingUser = null
    writeMockUser(pendingUser)
    return pendingUser
  },

  async cancelPendingSignIn() {
    mockPendingUser = null
  },

  async startPendingReEnrollment() {
    await simulateMockLoading('mfa-reenroll-start')
    const email = encodeURIComponent(mockPendingUser?.email ?? 'mina@example.test')
    const id = crypto.randomUUID?.() ?? `reenroll-${Date.now()}`
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString()
    mockPendingEnrollment = { id, secret: MOCK_SECRET, expiresAt }
    return {
      enrollmentId: id,
      secret: MOCK_SECRET,
      otpauthUri: `otpauth://totp/Zentra:${email}?secret=${MOCK_SECRET}&issuer=Zentra`,
      expiresAt,
    }
  },

  async confirmPendingReEnrollment(_pendingToken: string, _enrollmentId: string, code: string) {
    await simulateMockLoading('mfa-reenroll-confirm')
    if (!verifyMockCode(code, 'totp')) {
      throw new ApiError('Invalid verification code.', 422, { code: 'mfa_code_invalid' })
    }
    mockRound += 1
    mockBackupCodes = DEFAULT_BACKUP_CODES(mockRound)
    const pendingUser = mockPendingUser ?? {
      id: 'mock-demo-user',
      email: 'mina@example.test',
      name: 'Mina Lee',
      avatarUrl: null,
    }
    const status = readStatus()
    saveStatus({
      ...status,
      enrolled: true,
      mustReEnroll: false,
      blockedWorkspaceIds: [],
      backupCodesRemaining: mockBackupCodes.length,
      enabledAt: new Date().toISOString(),
      verifiedAt: new Date().toISOString(),
      backupCodesGeneratedAt: new Date().toISOString(),
      revision: status.revision + 1,
    })
    mockPendingUser = null
    writeMockUser(pendingUser)
    return { user: pendingUser, backupCodes: mockBackupCodes }
  },

  async requestHelp(email: string): Promise<MfaHelpReceipt> {
    void email
    await simulateMockLoading('mfa-help')
    if (window.localStorage.getItem(MFA_ERROR_KEY) === '429') throwInjectedError('429')
    return {
      reference: 'ZR-4827-K',
      message: 'Contact your Zentra platform owner through your usual work channel. Give them this reference. Keep your password private.',
      supportContact: window.localStorage.getItem(MFA_SUPPORT_KEY) || null,
    }
  },

  async cancelRecoveryByVeto(cancelToken: string) {
    await simulateMockLoading('mfa-veto')
    if (cancelToken.startsWith('0000')) {
      throw new ApiError('Recovery request not found.', 404, { code: 'recovery_unavailable' })
    }
    if (cancelToken.startsWith('ffff')) {
      throw new ApiError('This reset is already taking effect and cannot be cancelled.', 409, { code: 'reset_already_applying' })
    }
    const status = readStatus()
    saveStatus({ ...status, pendingRecovery: null })
  },

  async setWorkspaceMfaRequirement(workspaceId: string, required: boolean): Promise<WorkspaceMfaSetting> {
    await simulateMockLoading('mfa-ws-setting')
    const status = readStatus()
    if (!status.enrolled) {
      throw new ApiError('Turn on two-step sign-in on your own account before changing this setting.', 403, { code: 'proof_required' })
    }
    if (required && !readSetupAllowed()) {
      throw new ApiError('New two-step sign-in setup is closed.', 409, { code: 'setup_closed' })
    }
    const map = readWorkspaceMfaMap()
    map[workspaceId] = required
    saveWorkspaceMfaMap(map)
    return { workspaceId, requireMfa: required }
  },

  async lookupRecoveryTarget(input: { email: string; currentPassword: string; totpCode?: string }): Promise<RecoveryLookupResult> {
    await simulateMockLoading('mfa-lookup')
    const owner = readMockUser()
    if (window.localStorage.getItem(OWNER_KEY) && owner && window.localStorage.getItem(OWNER_KEY) !== owner.id) {
      throw new ApiError('Only the Platform owner can do this.', 403, { code: 'forbidden' })
    }
    if (input.currentPassword === 'wrong' || input.currentPassword.length < 4) {
      throw new ApiError('Current password is incorrect.', 400, { code: 'current_password_incorrect' })
    }
    const status = readStatus()
    if (status.enrolled) {
      if (!input.totpCode) throw new ApiError('Enter your authenticator code to continue.', 403, { code: 'proof_required' })
      if (!verifyMockCode(input.totpCode, 'totp')) {
        throw new ApiError('Invalid verification code.', 422, { code: 'mfa_code_invalid' })
      }
    }
    const normalized = input.email.trim().toLowerCase()
    if (owner && normalized === owner.email.trim().toLowerCase()) {
      throw new ApiError('Use the server recovery command to recover the Platform owner account.', 403, { code: 'self_recovery_requires_server' })
    }
    if (normalized === 'missing@example.test') {
      throw new ApiError('No matching account was found.', 404, { code: 'account_unavailable' })
    }
    if (normalized === 'ambiguous@example.test') {
      throw new ApiError('Multiple matching accounts found.', 409, { code: 'ambiguous_account' })
    }
    const existing = readRecoveryList().find((item) => item.state === 'scheduled' || item.state === 'applying') ?? null
    return {
      target: {
        id: 'mock-target-user',
        email: normalized,
        name: normalized.startsWith('mina') ? 'Mina Lee' : normalized.split('@')[0],
        enrolled: true,
        mustReEnroll: false,
        revision: 1,
      },
      activeCase: existing
        ? {
            id: existing.id,
            referenceCode: existing.referenceCode,
            state: existing.state,
            requestedAt: existing.requestedAt,
            completesAt: existing.completesAt,
            revision: existing.revision,
          }
        : null,
      confirmationToken: hexToken(`lookup-${normalized}-${Date.now()}`),
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    }
  },

  async listRecoveryRequests(state?: RecoveryRequestState | null, limit = 50) {
    await simulateMockLoading('mfa-recovery-list')
    const all = readRecoveryList()
    const filtered = state ? all.filter((item) => item.state === state) : all
    return { items: filtered.slice(0, limit) }
  },

  async createRecoveryRequest(input: CreateRecoveryInput): Promise<RecoveryRequestItem> {
    await simulateMockLoading('mfa-recovery-create')
    const list = readRecoveryList()
    if (list.some((item) => item.targetUserId === input.targetUserId && (item.state === 'scheduled' || item.state === 'applying'))) {
      throw new ApiError('A two-step sign-in reset is already scheduled for this account.', 409, { code: 'recovery_in_progress' })
    }
    const now = new Date()
    const completesAt = new Date(now.getTime() + 24 * 60 * 60_000)
    const created: RecoveryRequestItem = {
      id: crypto.randomUUID?.() ?? `rec-${Date.now()}`,
      targetUserId: input.targetUserId,
      referenceCode: 'ZR-4827-K',
      state: 'scheduled',
      verificationMethod: input.verificationMethod,
      reason: input.reason.trim(),
      requestedAt: now.toISOString(),
      completesAt: completesAt.toISOString(),
      revision: 1,
      noticeStatus: { bell: 'sent', email: 'email_unavailable' },
    }
    saveRecoveryList([created, ...list])
    return created
  },

  async cancelRecoveryRequestAsOwner(requestId: string, input: { reason?: string; revision?: number }) {
    await simulateMockLoading('mfa-recovery-owner-cancel')
    const list = readRecoveryList()
    const match = list.find((item) => item.id === requestId)
    if (!match) throw new ApiError('Recovery request not found.', 404, { code: 'recovery_unavailable' })
    if (match.state === 'applying' || match.state === 'completed') {
      throw new ApiError('This reset is already taking effect and cannot be cancelled.', 409, { code: 'reset_already_applying' })
    }
    if (input.revision && match.revision !== input.revision) {
      throw new ApiError('This request changed. Reload and try again.', 409, { code: 'revision_conflict' })
    }
    match.state = 'cancelled'
    match.cancelledAt = new Date().toISOString()
    match.revision += 1
    saveRecoveryList(list)
  },
}

// Keep TypeScript aware of mockPendingEnrollment used in diagnostics
export function getMockPendingEnrollment() {
  return mockPendingEnrollment
}

export function getMockWorkspaceMfa(workspaceId: string): boolean | undefined {
  const map = readWorkspaceMfaMap()
  return workspaceId in map ? Boolean(map[workspaceId]) : undefined
}
