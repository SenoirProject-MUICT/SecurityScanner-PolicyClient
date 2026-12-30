import { ApiError, clearPlatformOwnerCache } from '@/libs/api/client'
import { simulateMockLoading } from '@/libs/mock-delay'
import { DEFAULT_MAINTENANCE_MESSAGE, useMaintenanceStore } from '@/stores/maintenance-store'
import type {
  AuditArea,
  AuditEntry,
  AuditPage,
  CreatePasswordResetLinkInput,
  EmailServiceItem,
  EmailSettings,
  EmailTestResult,
  PlatformFlagKey,
  FeatureMap,
  NewEmailServiceInput,
  PasswordResetLinkResult,
  PlatformFlag,
  PlatformMaintenance,
  PlatformService,
  PublicFeatures,
  PublicMaintenance,
  SetActiveEmailInput,
  SetMaintenanceInput,
  StartEmailTestInput,
  UpdateEmailServiceInput,
} from './types'
import { EMAIL_SERVICE_LIMIT, portTlsMode, presetHost } from './email'

/**
 * LocalStorage-backed mock for VITE_DATA_MODE=mock (used by Playwright mock tests and local demos).
 *
 * Keys:
 *   zentra.mock.setup.owner              userId of the Platform owner
 *   zentra.mock.platform.flags           JSON partial map { draftWithAi?: boolean, notifications?: boolean, thaiLanguage?: boolean }
 *   zentra.mock.platform.flags.error     '500' | '403' | 'load'
 *   zentra.mock.platform.maintenance     JSON PlatformMaintenance
 *   zentra.mock.platform.maintenance.error '403' | '409' | '500' | 'load'
 *   zentra.mock.platform.audit           JSON Partial<Record<AuditArea, AuditEntry[]>>
 *   zentra.mock.platform.audit.error     'load'
 */
const OWNER_KEY = 'zentra.mock.setup.owner'
const FLAGS_KEY = 'zentra.mock.platform.flags'
const FLAGS_ERR_KEY = 'zentra.mock.platform.flags.error'
const MAINT_KEY = 'zentra.mock.platform.maintenance'
const MAINT_ERR_KEY = 'zentra.mock.platform.maintenance.error'
const AUDIT_KEY = 'zentra.mock.platform.audit'
const AUDIT_ERR_KEY = 'zentra.mock.platform.audit.error'
const EMAIL_KEY = 'zentra.mock.platform.email'
const RESET_LINK_ERR_KEY = 'zentra.mock.passwordResetLink.error'
const issuedMockResetKeys = new Map<string, { email: string; id: string; expiresAt: string }>()

function readEmailSettings(): EmailSettings {
  const fallback: EmailSettings = {
    activeServiceId: null,
    generation: 1,
    emailLinkState: 'off',
    lastSentAt: null,
    failing: null,
    services: [],
  }
  try {
    const raw = read(EMAIL_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<EmailSettings>
    return {
      activeServiceId: parsed.activeServiceId ?? null,
      generation: typeof parsed.generation === 'number' ? parsed.generation : 1,
      emailLinkState: parsed.emailLinkState ?? (parsed.activeServiceId ? 'available' : 'off'),
      lastSentAt: parsed.lastSentAt ?? null,
      failing: parsed.failing ?? null,
      services: Array.isArray(parsed.services) ? parsed.services : [],
    }
  } catch { return fallback }
}

const mockEmailTests = new Map<string, EmailTestResult>()

type FlagSpec = {
  key: PlatformFlagKey
  name: string
  description: string
  offEffect: string
  default: boolean
}

const REGISTRY: FlagSpec[] = [
  {
    key: 'draftWithAi',
    name: 'Draft with AI',
    description: 'Writes a first policy draft from a short description.',
    offEffect: 'While off, the sidebar shows it as “Soon”.',
    default: true,
  },
  {
    key: 'notifications',
    name: 'Notifications',
    description: 'The bell in the sidebar, with review and policy updates.',
    offEffect: 'While off, the bell is hidden.',
    default: true,
  },
  {
    key: 'thaiLanguage',
    name: 'Thai language',
    description: 'Lets people switch Zentra’s interface between English and Thai.',
    offEffect: 'While off, everyone sees English and the language picker is hidden.',
    default: false,
  },
  {
    key: 'openRegistration',
    name: 'Open registration',
    description: 'Anyone who can open this Zentra can create an account.',
    offEffect: 'While off, people need an invite link or a join code.',
    default: true,
  },
  {
    key: 'allowWorkspaceCreationWhenClosed',
    name: 'Everyone can create workspaces',
    description: 'People with an account can create their own workspaces.',
    offEffect: 'While off, only you can create workspaces.',
    default: false,
  },
  {
    key: 'twoStepSignIn',
    name: 'Allow new two-step setup',
    description: 'Lets people turn on two-step sign-in with an authenticator app.',
    offEffect: 'While off, new setup and new workspace requirements are closed. Existing protection keeps working.',
    default: true,
  },
  {
    key: 'requireTwoStepForAdmins',
    name: 'Require two-step sign-in for admins',
    description: 'Requires Platform owners, workspace Owners, and Security admins to use two-step sign-in.',
    offEffect: 'While off, each person and workspace Owner decides.',
    default: false,
  },
]

const read = (key: string) => {
  try { return window.localStorage.getItem(key) } catch { return null }
}
const write = (key: string, value: string) => {
  try { window.localStorage.setItem(key, value) } catch { /* ignore private mode */ }
}

function currentUser(): { id: string; name: string } | null {
  try {
    const parsed = JSON.parse(read('policy-desk.mock-auth.v1') ?? 'null') as { id?: string; name?: string } | null
    return parsed?.id ? { id: parsed.id, name: parsed.name || 'Platform owner' } : null
  } catch { return null }
}

function requireOwner() {
  const user = currentUser()
  if (!user) throw new ApiError('Sign in to continue.', 401)
  if (read(OWNER_KEY) !== user.id) {
    clearPlatformOwnerCache()
    throw new ApiError('Only the Platform owner can do this.', 403)
  }
  return user
}

function readFlagsMap(): Record<string, { enabled: boolean; updatedAt: string | null }> {
  try {
    const parsed = JSON.parse(read(FLAGS_KEY) ?? '{}') as Record<string, unknown>
    const out: Record<string, { enabled: boolean; updatedAt: string | null }> = {}
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === 'boolean') out[key] = { enabled: val, updatedAt: null }
      else if (val && typeof val === 'object' && 'enabled' in val) {
        const entry = val as { enabled: boolean; updatedAt?: string | null }
        out[key] = { enabled: Boolean(entry.enabled), updatedAt: entry.updatedAt ?? null }
      }
    }
    return out
  } catch { return {} }
}

function readMaintenanceRow(): PlatformMaintenance {
  const fallback: PlatformMaintenance = {
    enabled: false,
    message: DEFAULT_MAINTENANCE_MESSAGE,
    backAt: null,
    note: null,
    startedAt: null,
    version: 1,
  }
  try {
    const raw = read(MAINT_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<PlatformMaintenance>
    return {
      enabled: Boolean(parsed.enabled),
      message: typeof parsed.message === 'string' && parsed.message ? parsed.message : DEFAULT_MAINTENANCE_MESSAGE,
      backAt: parsed.backAt ?? null,
      note: parsed.note ?? null,
      startedAt: parsed.startedAt ?? null,
      version: typeof parsed.version === 'number' ? parsed.version : 1,
    }
  } catch { return fallback }
}

function readAuditMap(): Partial<Record<AuditArea, AuditEntry[]>> {
  try {
    return JSON.parse(read(AUDIT_KEY) ?? '{}') as Partial<Record<AuditArea, AuditEntry[]>>
  } catch { return {} }
}

function appendAudit(area: AuditArea, actorName: string, summary: string, note: string | null) {
  const map = readAuditMap()
  const list = map[area] ?? []
  const maxId = Object.values(map).flat().reduce((max, item) => Math.max(max, item?.id ?? 0), 0)
  const entry: AuditEntry = {
    id: maxId + 1,
    at: new Date().toISOString(),
    actorName,
    summary,
    note: note?.trim() || null,
  }
  map[area] = [entry, ...list]
  write(AUDIT_KEY, JSON.stringify(map))
}

function sanitizePlain(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\t\r\n]+/g, ' ').replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim()
}

export const mockPlatformService: PlatformService = {
  async getFlags(): Promise<PlatformFlag[]> {
    await simulateMockLoading()
    if (read(FLAGS_ERR_KEY) === '403') {
      clearPlatformOwnerCache()
      throw new ApiError('Only the Platform owner can do this.', 403)
    }
    requireOwner()
    if (read(FLAGS_ERR_KEY) === 'load') throw new ApiError('Couldn’t load feature flags.', 500)
    const stored = readFlagsMap()
    return REGISTRY.map((spec) => {
      const override = stored[spec.key]
      const enabled = override ? override.enabled : spec.default
      return {
        key: spec.key,
        name: spec.name,
        description: spec.description,
        offEffect: spec.offEffect,
        enabled,
        isDefault: enabled === spec.default,
        updatedAt: override?.updatedAt ?? null,
      }
    })
  },

  async setFlag(key: PlatformFlagKey, enabled: boolean, note?: string | null): Promise<PlatformFlag> {
    await simulateMockLoading()
    const err = read(FLAGS_ERR_KEY)
    if (err === '403') {
      clearPlatformOwnerCache()
      throw new ApiError('Only the Platform owner can do this.', 403)
    }
    const owner = requireOwner()
    if (err === '500') throw new ApiError('Couldn’t save. Check your connection and try again.', 500)
    const spec = REGISTRY.find((item) => item.key === key)
    if (!spec) throw new ApiError('Feature flag not found.', 404)
    const stored = readFlagsMap()
    const now = new Date().toISOString()
    stored[key] = { enabled, updatedAt: now }
    write(FLAGS_KEY, JSON.stringify(stored))
    appendAudit('flags', owner.name, `${enabled ? 'turned on' : 'turned off'} ${spec.name}`, note ?? null)
    return {
      key: spec.key,
      name: spec.name,
      description: spec.description,
      offEffect: spec.offEffect,
      enabled,
      isDefault: enabled === spec.default,
      updatedAt: now,
    }
  },

  async getFeatures(): Promise<FeatureMap> {
    await simulateMockLoading()
    const user = currentUser()
    if (!user) throw new ApiError('Sign in to continue.', 401)
    const maint = readMaintenanceRow()
    if (maint.enabled && read(OWNER_KEY) !== user.id) {
      useMaintenanceStore.getState().activate({ message: maint.message, backAt: maint.backAt })
      throw new ApiError(maint.message, 503, { reason: 'maintenance', backAt: maint.backAt })
    }
    const stored = readFlagsMap()
    return {
      draftWithAi: stored.draftWithAi ? stored.draftWithAi.enabled : true,
      notifications: stored.notifications ? stored.notifications.enabled : true,
      thaiLanguage: stored.thaiLanguage ? stored.thaiLanguage.enabled : false,
    }
  },

  async getPublicFeatures(): Promise<PublicFeatures> {
    await simulateMockLoading()
    const stored = readFlagsMap()
    return { thaiLanguage: stored.thaiLanguage ? stored.thaiLanguage.enabled : false }
  },

  async getPublicMaintenance(): Promise<PublicMaintenance> {
    await simulateMockLoading()
    const row = readMaintenanceRow()
    if (!row.enabled) return { enabled: false }
    return { enabled: true, message: row.message, backAt: row.backAt }
  },

  async getMaintenance(): Promise<PlatformMaintenance> {
    await simulateMockLoading()
    if (read(MAINT_ERR_KEY) === '403') {
      clearPlatformOwnerCache()
      throw new ApiError('Only the Platform owner can do this.', 403)
    }
    requireOwner()
    if (read(MAINT_ERR_KEY) === 'load') throw new ApiError('Couldn’t load maintenance settings.', 500)
    return readMaintenanceRow()
  },

  async setMaintenance(input: SetMaintenanceInput): Promise<PlatformMaintenance> {
    await simulateMockLoading()
    const err = read(MAINT_ERR_KEY)
    if (err === '403') {
      clearPlatformOwnerCache()
      throw new ApiError('Only the Platform owner can do this.', 403)
    }
    const owner = requireOwner()
    if (err === '500') throw new ApiError('Couldn’t save. Check your connection and try again.', 500)
    if (err === '409') throw new ApiError('Maintenance settings changed in another session. Reload and try again.', 409)

    const previous = readMaintenanceRow()
    if (previous.version !== input.version) {
      throw new ApiError('Maintenance settings changed in another session. Reload and try again.', 409)
    }

    const fields: Record<string, string> = {}
    const cleanedMessage = sanitizePlain(input.message)
    if (!cleanedMessage) fields.message = 'Enter a message to show while maintenance is on.'
    else if (cleanedMessage.length > 280) fields.message = 'Keep the message to 280 characters or fewer.'

    const cleanedNote = input.note ? sanitizePlain(input.note) || null : null
    if (cleanedNote && cleanedNote.length > 280) fields.note = 'Keep the note to 280 characters or fewer.'

    const turningOff = previous.enabled && !input.enabled
    if (input.backAt) {
      const ts = Date.parse(input.backAt)
      if (Number.isNaN(ts)) fields.backAt = 'Enter a valid date and time.'
      else if (!turningOff && ts <= Date.now()) fields.backAt = 'Choose a time in the future.'
    }
    if (Object.keys(fields).length) {
      throw new ApiError(Object.values(fields)[0], 422, { fields })
    }

    const now = new Date().toISOString()
    const startedAt = !previous.enabled && input.enabled ? now : input.enabled ? previous.startedAt : null
    const next: PlatformMaintenance = {
      enabled: input.enabled,
      message: cleanedMessage,
      backAt: input.backAt,
      note: cleanedNote,
      startedAt,
      version: previous.version + 1,
    }
    write(MAINT_KEY, JSON.stringify(next))

    const summary = !previous.enabled && input.enabled
      ? 'turned on maintenance mode'
      : previous.enabled && !input.enabled
        ? 'turned off maintenance mode'
        : 'changed the maintenance message'
    appendAudit('maintenance', owner.name, summary, cleanedNote)
    return next
  },

  async getAudit(area: AuditArea, limit = 5, before?: number | null): Promise<AuditPage> {
    await simulateMockLoading()
    requireOwner()
    if (read(AUDIT_ERR_KEY) === 'load') throw new ApiError('Couldn’t load recent changes.', 500)
    const all = (readAuditMap()[area] ?? []).slice().sort((a, b) => b.id - a.id)
    const filtered = before !== undefined && before !== null ? all.filter((item) => item.id < before) : all
    const items = filtered.slice(0, limit)
    const nextBefore = filtered.length > limit ? items[items.length - 1]?.id ?? null : null
    return { items, nextBefore }
  },

  async getEmailSettings(): Promise<EmailSettings> {
    await simulateMockLoading()
    requireOwner()
    return readEmailSettings()
  },

  async createEmailService(input: NewEmailServiceInput): Promise<EmailServiceItem> {
    await simulateMockLoading()
    const owner = requireOwner()
    const state = readEmailSettings()
    if (state.services.length >= EMAIL_SERVICE_LIMIT) {
      throw new ApiError('Delete a saved service before adding another.', 409, { code: 'service_limit_reached' })
    }
    const now = new Date().toISOString()
    const port = input.port ?? (input.provider === 'resend' ? 465 : 587)
    const created: EmailServiceItem = {
      id: `mock-email-${Date.now()}`,
      provider: input.provider,
      label: sanitizePlain(input.label),
      host: input.provider === 'other' ? sanitizePlain(input.host ?? '') : presetHost(input.provider, input.region),
      port,
      tlsMode: input.tlsMode ?? portTlsMode(port) ?? 'starttls',
      region: input.provider === 'ses' ? input.region ?? null : null,
      fromEmail: sanitizePlain(input.fromEmail),
      fromName: sanitizePlain(input.fromName),
      hasSecret: true,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    }
    // Mock never persists raw keys or passwords.
    write(EMAIL_KEY, JSON.stringify({ ...state, services: [...state.services, created] }))
    appendAudit('email', owner.name, `added ${created.label}`, null)
    return created
  },

  async updateEmailService(id: string, input: UpdateEmailServiceInput): Promise<EmailServiceItem> {
    await simulateMockLoading()
    const owner = requireOwner()
    const state = readEmailSettings()
    const current = state.services.find((item) => item.id === id)
    if (!current) throw new ApiError('That email service no longer exists.', 404, { code: 'service_not_found' })
    if (state.activeServiceId === id) {
      throw new ApiError('This service is in use. Switch or turn off email first.', 409, { code: 'service_active' })
    }
    if (current.revision !== input.revision) {
      throw new ApiError('This service changed. Reload and try again.', 409, { code: 'revision_conflict' })
    }
    const port = input.port ?? current.port
    const updated: EmailServiceItem = {
      ...current,
      label: input.label ? sanitizePlain(input.label) : current.label,
      fromEmail: input.fromEmail ? sanitizePlain(input.fromEmail) : current.fromEmail,
      fromName: input.fromName ? sanitizePlain(input.fromName) : current.fromName,
      host: current.provider === 'other'
        ? (input.host ? sanitizePlain(input.host) : current.host)
        : presetHost(current.provider, input.region ?? current.region),
      port,
      tlsMode: input.tlsMode ?? portTlsMode(port) ?? current.tlsMode,
      region: current.provider === 'ses' ? (input.region ?? current.region) : null,
      hasSecret: true,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
    }
    write(EMAIL_KEY, JSON.stringify({
      ...state,
      services: state.services.map((item) => (item.id === id ? updated : item)),
    }))
    appendAudit('email', owner.name, `changed ${updated.label}`, null)
    return updated
  },

  async deleteEmailService(id: string): Promise<void> {
    await simulateMockLoading()
    const owner = requireOwner()
    const state = readEmailSettings()
    if (state.activeServiceId === id) {
      throw new ApiError('This service is in use. Switch or turn off email first.', 409, { code: 'service_active' })
    }
    const target = state.services.find((item) => item.id === id)
    if (!target) return
    write(EMAIL_KEY, JSON.stringify({ ...state, services: state.services.filter((item) => item.id !== id) }))
    appendAudit('email', owner.name, `deleted ${target.label}`, null)
  },

  async startEmailTest(id: string, input: StartEmailTestInput): Promise<EmailTestResult> {
    await simulateMockLoading()
    const owner = requireOwner()
    const state = readEmailSettings()
    const target = state.services.find((item) => item.id === id)
    if (!target) throw new ApiError('That email service no longer exists.', 404, { code: 'service_not_found' })
    const now = new Date().toISOString()
    const result: EmailTestResult = {
      id: `mock-test-${Date.now()}`,
      serviceId: id,
      revision: input.revision,
      generation: input.generation,
      delivery: { state: 'submitted', failureCode: null, updatedAt: now },
      validUntil: new Date(Date.now() + 10 * 60_000).toISOString(),
    }
    mockEmailTests.set(result.id, result)
    appendAudit('email', owner.name, `sent a test email with ${target.label}`, null)
    return result
  },

  async getEmailTest(testId: string): Promise<EmailTestResult> {
    await simulateMockLoading()
    requireOwner()
    const found = mockEmailTests.get(testId)
    if (!found) throw new ApiError('That test email no longer exists.', 404, { code: 'test_not_found' })
    return found
  },

  async setActiveEmail(input: SetActiveEmailInput): Promise<EmailSettings> {
    await simulateMockLoading()
    const owner = requireOwner()
    const state = readEmailSettings()
    if (state.generation !== input.generation) {
      throw new ApiError('The email settings changed. Reload and try again.', 409, { code: 'generation_conflict' })
    }
    if (input.serviceId === null) {
      const next: EmailSettings = {
        ...state,
        activeServiceId: null,
        generation: state.generation + 1,
        emailLinkState: 'off',
        failing: null,
      }
      write(EMAIL_KEY, JSON.stringify(next))
      appendAudit('email', owner.name, 'turned off email', null)
      return next
    }
    const target = state.services.find((item) => item.id === input.serviceId)
    if (!target) throw new ApiError('That email service no longer exists.', 404, { code: 'service_not_found' })
    const previous = state.services.find((item) => item.id === state.activeServiceId)
    const next: EmailSettings = {
      ...state,
      activeServiceId: input.serviceId,
      generation: state.generation + 1,
      emailLinkState: 'available',
      failing: null,
      lastSentAt: new Date().toISOString(),
    }
    write(EMAIL_KEY, JSON.stringify(next))
    appendAudit(
      'email',
      owner.name,
      previous ? `switched email from ${previous.label} to ${target.label}` : `connected ${target.label}`,
      null,
    )
    return next
  },

  async createPasswordResetLink(input: CreatePasswordResetLinkInput, idempotencyKey: string): Promise<PasswordResetLinkResult> {
    await simulateMockLoading()
    const owner = requireOwner()
    const targetEmail = input.email.trim().toLowerCase()
    const authUser = (() => {
      try { return JSON.parse(read('policy-desk.mock-auth.v1') ?? 'null') as { email?: string } | null } catch { return null }
    })()
    const forced = read(RESET_LINK_ERR_KEY)
    if (forced === 'current_password_incorrect' || input.currentPassword === 'wrong-password') {
      throw new ApiError('That password isn’t right.', 400, { code: 'current_password_incorrect' })
    }
    if (forced === 'rate_limited') {
      throw new ApiError('Try again later.', 429, { code: 'rate_limited', retryAfterSeconds: 300 })
    }
    if (forced === 'app_address_invalid') {
      throw new ApiError('Zentra’s own address is not set up.', 409, { code: 'app_address_invalid' })
    }
    if (forced === 'recovery_in_progress') {
      throw new ApiError('This password is already being changed. Try again in a few minutes.', 409, { code: 'recovery_in_progress' })
    }
    if (forced === 'idempotency_conflict') {
      throw new ApiError('Start again and make a new link.', 409, { code: 'idempotency_conflict' })
    }
    if (authUser?.email && targetEmail === authUser.email.trim().toLowerCase()) {
      throw new ApiError('You can’t make a link for your own account.', 403, { code: 'reset_target_forbidden' })
    }
    if (forced === 'account_not_found' || targetEmail === 'missing@example.com') {
      throw new ApiError('No account uses this address.', 404, { code: 'account_not_found' })
    }
    if (forced === 'use_email_recovery') {
      throw new ApiError('This person can get a link by email. Ask them to use “Forgot password?” on the sign-in page.', 409, { code: 'use_email_recovery' })
    }
    const existing = issuedMockResetKeys.get(idempotencyKey)
    if (existing) {
      if (existing.email !== targetEmail) {
        throw new ApiError('Start again and make a new link.', 409, { code: 'idempotency_conflict' })
      }
      return { id: existing.id, resetUrl: null, expiresAt: existing.expiresAt }
    }
    const id = `mock-reset-${Date.now()}`
    const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString()
    issuedMockResetKeys.set(idempotencyKey, { email: targetEmail, id, expiresAt })
    const bytes = new Uint8Array(32)
    crypto.getRandomValues(bytes)
    const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    // Never store the link or token in the audit log.
    appendAudit('accounts', owner.name, `made a reset link for ${targetEmail}`, input.note ?? null)
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://zentra.example.com'
    return {
      id,
      resetUrl: forced === 'replay' ? null : `${origin}/reset-password#token=${token}`,
      expiresAt,
    }
  },
}
