import { ApiError } from '@/libs/api/client'
import { queryClient } from '@/libs/api/query-client'
import { simulateMockLoading } from '@/libs/mock-delay'
import { DEFAULT_MAINTENANCE_MESSAGE, useMaintenanceStore } from '@/stores/maintenance-store'
import type {
  AuditArea,
  AuditEntry,
  AuditPage,
  FeatureKey,
  FeatureMap,
  PlatformFlag,
  PlatformMaintenance,
  PlatformService,
  PublicMaintenance,
  SetMaintenanceInput,
} from './types'

/**
 * LocalStorage-backed mock for VITE_DATA_MODE=mock (used by Playwright mock tests and local demos).
 *
 * Keys:
 *   zentra.mock.setup.owner              userId of the Platform owner
 *   zentra.mock.platform.flags           JSON partial map { draftWithAi?: boolean, notifications?: boolean }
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

type FlagSpec = {
  key: FeatureKey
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
    void queryClient.invalidateQueries({ queryKey: ['setup', 'platform-me'] })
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
      void queryClient.invalidateQueries({ queryKey: ['setup', 'platform-me'] })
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

  async setFlag(key: FeatureKey, enabled: boolean, note?: string | null): Promise<PlatformFlag> {
    await simulateMockLoading()
    const err = read(FLAGS_ERR_KEY)
    if (err === '403') {
      void queryClient.invalidateQueries({ queryKey: ['setup', 'platform-me'] })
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
    }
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
      void queryClient.invalidateQueries({ queryKey: ['setup', 'platform-me'] })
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
      void queryClient.invalidateQueries({ queryKey: ['setup', 'platform-me'] })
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
}
