import i18n from '../i18n/index.ts'
import type { AppNotification, NotificationCategory } from './types.ts'

type Data = Record<string, unknown>
type Item = Pick<AppNotification, 'type' | 'title' | 'body'> & { data?: Record<string, unknown> }
export type RenderedNotification = { title: string; body: string | null }

const TITLE_LIMIT = 140

const tr = (key: string, language: string, params?: Record<string, unknown>): string =>
  (i18n.t as unknown as (key: string, options?: Record<string, unknown>) => string)(`errors:notifications.${key}`, { ...(params ?? {}), lng: language })

const clean = (value: string): string => value.trim().replace(/\s+/g, ' ')

function truncate(text: string, limit = TITLE_LIMIT): string {
  if (text.length <= limit) return text
  if (limit <= 1) return text.slice(0, limit)
  return `${text.slice(0, limit - 1).trimEnd()}…`
}

function value(data: Data, key: string): string | null {
  const found = data[key]
  if (typeof found === 'string') return found
  if (typeof found === 'number' && Number.isFinite(found)) return String(found)
  return null
}

function required(data: Data, keys: string[]): Data | null {
  const values: Data = {}
  for (const key of keys) {
    const found = value(data, key)
    if (!found || !found.trim()) return null
    values[key] = found
  }
  return values
}

const ROLE_KEYS: Record<string, string> = {
  owner: 'roles.owner',
  'security admin': 'roles.securityAdmin',
  security_admin: 'roles.securityAdmin',
  reviewer: 'roles.reviewer',
}

const THAI_MONTHS: Record<string, string> = {
  Jan: 'ม.ค.', Feb: 'ก.พ.', Mar: 'มี.ค.', Apr: 'เม.ย.', May: 'พ.ค.', Jun: 'มิ.ย.',
  Jul: 'ก.ค.', Aug: 'ส.ค.', Sep: 'ก.ย.', Oct: 'ต.ค.', Nov: 'พ.ย.', Dec: 'ธ.ค.',
}

function localizeRole(raw: string, language: string): string {
  if (!language.toLowerCase().startsWith('th')) return raw
  const key = ROLE_KEYS[raw.trim().toLowerCase()]
  return key ? tr(key, language) : raw
}

function localizeAnswer(raw: string, language: string): string {
  if (!language.toLowerCase().startsWith('th')) return raw
  if (raw === 'accepted') return tr('answers.accepted', language)
  if (raw === 'declined') return tr('answers.declined', language)
  return raw
}

function localizeDate(raw: string, language: string): string {
  if (!language.toLowerCase().startsWith('th')) return raw
  return raw.replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g, (month) => THAI_MONTHS[month] ?? month)
}

/** Policy names are capped so the finished title stays within the server's 140-character limit. */
function titleFor(type: string, values: Data, language: string): string {
  const key = `types.${type}.title`
  if (typeof values.policy === 'string') {
    const policyName = clean(values.policy) || 'Untitled policy'
    const withoutPolicy = clean(tr(key, language, { ...values, policy: '' }))
    const maxPolicy = Math.max(TITLE_LIMIT - withoutPolicy.length, 1)
    return truncate(clean(tr(key, language, { ...values, policy: truncate(policyName, maxPolicy) })), TITLE_LIMIT)
  }
  return truncate(clean(tr(key, language, values)), TITLE_LIMIT)
}

const ENDING_SOON_BODY_TYPES: Record<string, string> = {
  'You wrote this policy. Edit it to choose a new end date, or let it end.': 'authorEditor',
  'You wrote this policy. A security admin can choose a new end date.': 'authorReadonly',
  'Edit it to choose a new end date, or let it end.': 'default',
}

function endingSoonBody(stored: string | null | undefined, language: string): string | null {
  if (!stored || !stored.trim()) return tr('endingSoonBodies.default', language)
  const key = ENDING_SOON_BODY_TYPES[clean(stored)]
  return key ? tr(`endingSoonBodies.${key}`, language) : stored
}

function bodyFor(type: string, values: Data, stored: string | null | undefined, language: string): string | null {
  const key = `types.${type}.body`
  if (i18n.exists(`errors:notifications.${key}`, { lng: language })) return tr(key, language, values)
  return stored ?? null
}

/**
 * Builds the title and body for one notification from its server `type` + `data`, in English or
 * Thai. Returns null when the type is unknown, is an announcement (its title is author-written),
 * or is missing data needed for its sentence, so callers fall back to the stored title and body.
 */
export function renderNotification(item: Item, language: string = i18n.language): RenderedNotification | null {
  const lang = language || 'en'
  const data = item.data && typeof item.data === 'object' ? item.data : {}
  const type = item.type
  if (type === 'app.announcement' || type === 'workspace.announcement') return null

  let values: Data | null = null
  switch (type) {
    case 'app.update_available':
    case 'app.release_published':
      values = required(data, ['version'])
      break
    case 'app.maintenance_scheduled':
      values = required(data, ['when'])
      break
    case 'workspace.invitation_received': {
      const base = required(data, ['name', 'workspace_name', 'role'])
      if (base) values = { name: base.name, workspace: base.workspace_name, role: localizeRole(base.role as string, lang) }
      break
    }
    case 'workspace.your_role_changed': {
      const base = required(data, ['role'])
      if (base) values = { role: localizeRole(base.role as string, lang) }
      break
    }
    case 'workspace.you_were_added':
      values = {}
      break
    case 'workspace.you_were_removed': {
      const base = required(data, ['workspace_name'])
      if (base) values = { workspace: base.workspace_name }
      break
    }
    case 'workspace.member_joined':
    case 'workspace.member_left': {
      const base = required(data, ['name'])
      if (base) values = { name: base.name }
      break
    }
    case 'workspace.invitation_answered': {
      const base = required(data, ['name', 'answer'])
      if (base) values = { name: base.name, answer: localizeAnswer((base.answer as string).trim(), lang) }
      break
    }
    case 'workspace.member_role_changed': {
      const base = required(data, ['actor', 'name', 'role'])
      if (base) {
        values = {
          actor: base.actor,
          name: base.name,
          role: localizeRole((base.role as string).trim(), lang),
        }
      }
      break
    }
    case 'workspace.github_sync_failed': {
      const base = required(data, ['repository'])
      if (base) values = { repository: base.repository }
      break
    }
    case 'workspace.github_connection_lost':
    case 'workspace.scan_review_assigned':
    case 'account.password_changed':
    case 'account.email_changed':
    case 'account.platform_owner_granted':
    case 'account.mfa_enabled':
    case 'account.mfa_disabled':
    case 'account.mfa_recovery_cancelled':
    case 'account.mfa_recovery_completed':
      values = {}
      break
    case 'account.mfa_recovery_scheduled': {
      const base = required(data, ['when'])
      if (base) values = { when: base.when }
      break
    }
    case 'workspace.scan_review_overdue':
    case 'workspace.scan_blocked': {
      const base = required(data, ['number', 'repository'])
      if (base) values = { number: base.number, repository: base.repository }
      break
    }
    case 'workspace.channel_broken': {
      const base = required(data, ['channel', 'service'])
      if (base) values = { channel: base.channel, service: base.service }
      break
    }
    case 'workspace.policy_changed': {
      const base = required(data, ['name', 'policy'])
      if (base) values = { name: base.name, policy: base.policy }
      break
    }
    case 'workspace.policy_waiting_approval': {
      const base = required(data, ['policy'])
      if (base) values = { policy: base.policy }
      break
    }
    case 'workspace.policy_approved':
    case 'workspace.policy_rejected': {
      const base = required(data, ['name', 'policy'])
      if (base) values = { name: base.name, policy: base.policy }
      break
    }
    case 'workspace.policy_ending_soon': {
      const base = required(data, ['policy', 'end_date'])
      if (base) values = { policy: base.policy, date: localizeDate((base.end_date as string).trim(), lang) }
      break
    }
    case 'workspace.policy_read_required': {
      const base = required(data, ['policy'])
      if (base) values = { policy: base.policy }
      break
    }
    default:
      return null
  }
  if (!values) return null

  const title = titleFor(type, values, lang)
  if (!title) return null
  const body = type === 'workspace.policy_ending_soon'
    ? endingSoonBody(item.body, lang)
    : bodyFor(type, values, item.body, lang)
  return { title, body }
}

/**
 * What a notification row shows. English keeps the stored server text (identical to today);
 * Thai builds the sentence from `type` + `data`, falling back to the stored title/body when the
 * type is unknown or its data is missing.
 */
export function notificationCopy(item: Item, language: string = i18n.language): RenderedNotification {
  const stored = { title: item.title, body: item.body ?? null }
  if (!(language || 'en').toLowerCase().startsWith('th')) return stored
  return renderNotification(item, language) ?? stored
}

type SourceItem = Pick<AppNotification, 'type' | 'category' | 'workspace'>

export function sourceLabel(item: SourceItem, language: string = i18n.language): string {
  if (item.type === 'workspace.invitation_received') return tr('source.invitation', language)
  if (item.workspace) return item.workspace.name
  if (item.category === 'app') return tr('source.zentra', language)
  if (item.category === 'account') return tr('source.account', language)
  return tr('source.workspace', language)
}

export function filterLabel(category: NotificationCategory, language: string = i18n.language): string {
  return tr(`filters.${category}`, language)
}

export function bellName(count: number, language: string = i18n.language): string {
  return count > 0 ? tr('bell.unread', language, { count }) : tr('bell.label', language)
}

export function bellTooltip(count: number, language: string = i18n.language): string {
  return count > 0 ? tr('tooltip.unread', language, { count }) : tr('tooltip.label', language)
}

export function notificationPendingLabel(count: number, language: string = i18n.language): string {
  return count === 1 ? tr('panel.newOne', language) : tr('panel.newOther', language, { count })
}
