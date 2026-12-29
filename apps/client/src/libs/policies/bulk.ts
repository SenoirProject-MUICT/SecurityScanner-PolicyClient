import i18n from '../i18n/index.ts'

export const POLICY_BULK_MAX = 200
export const POLICY_BULK_TYPED_CONFIRM_THRESHOLD = 10

export const POLICY_BULK_LIMIT_MESSAGE = 'You can change up to 200 policies at a time.'
export const POLICY_BULK_FORBIDDEN_MESSAGE = 'You can’t change policies any more. Ask the workspace owner.'

export type PolicyBulkAction = 'activate' | 'deactivate' | 'delete'

export type PolicyBulkResultCode =
  | 'changed'
  | 'unchanged'
  | 'not_found'
  | 'not_approved'
  | 'changed_since_read'
  | 'failed'

export type PolicyBulkItem = {
  id: string
  updatedAt?: string
}

export type PolicyBulkRequest = {
  action: PolicyBulkAction
  items: PolicyBulkItem[]
  localDate?: string
}

export type PolicyBulkResult = {
  id: string
  result: PolicyBulkResultCode
}

export type PolicyBulkFailure = {
  id: string
  result: Exclude<PolicyBulkResultCode, 'changed' | 'unchanged' | 'not_found'>
}

const APPROVED_STATUSES = new Set(['active', 'inactive'])

/** Client-side guard matching `PolicyBulkInput` in the backend schema. */
export function validateBulkInput(input: PolicyBulkRequest): void {
  if (input.items.length < 1) {
    throw new Error(i18n.t('policies:bulk.validation.empty'))
  }
  if (input.items.length > POLICY_BULK_MAX) {
    throw new Error(i18n.t('policies:bulk.validation.limit'))
  }
  const seen = new Set<string>()
  for (const item of input.items) {
    if (seen.has(item.id)) {
      throw new Error(i18n.t('policies:bulk.validation.duplicate'))
    }
    seen.add(item.id)
    if (input.action === 'delete' && !item.updatedAt) {
      throw new Error(i18n.t('policies:bulk.validation.reloadDelete'))
    }
  }
}

export function partitionForBulkToggle<T extends { status: string }>(
  policies: readonly T[],
  action: 'activate' | 'deactivate',
): { eligible: T[]; notApproved: T[]; alreadyTarget: T[] } {
  const target = action === 'activate' ? 'active' : 'inactive'
  const eligible: T[] = []
  const notApproved: T[] = []
  const alreadyTarget: T[] = []
  for (const policy of policies) {
    if (!APPROVED_STATUSES.has(policy.status)) notApproved.push(policy)
    else if (policy.status === target) alreadyTarget.push(policy)
    else eligible.push(policy)
  }
  return { eligible, notApproved, alreadyTarget }
}

export function summarizeBulkResults(results: readonly PolicyBulkResult[]): {
  changedCount: number
  unchangedCount: number
  notFoundCount: number
  failed: PolicyBulkFailure[]
} {
  let changedCount = 0
  let unchangedCount = 0
  let notFoundCount = 0
  const failed: PolicyBulkFailure[] = []
  for (const row of results) {
    if (row.result === 'changed') changedCount += 1
    else if (row.result === 'unchanged') unchangedCount += 1
    else if (row.result === 'not_found') notFoundCount += 1
    else failed.push({ id: row.id, result: row.result })
  }
  return { changedCount, unchangedCount, notFoundCount, failed }
}

const BUSY_KEY = {
  activate: { one: 'policies:bulk.busy.activateOne', many: 'policies:bulk.busy.activateMany' },
  deactivate: { one: 'policies:bulk.busy.deactivateOne', many: 'policies:bulk.busy.deactivateMany' },
  delete: { one: 'policies:bulk.busy.deleteOne', many: 'policies:bulk.busy.deleteMany' },
} as const
const DONE_KEY = {
  activate: { one: 'policies:bulk.done.activateOne', many: 'policies:bulk.done.activateMany' },
  deactivate: { one: 'policies:bulk.done.deactivateOne', many: 'policies:bulk.done.deactivateMany' },
  delete: { one: 'policies:bulk.done.deleteOne', many: 'policies:bulk.done.deleteMany' },
} as const
const PARTIAL_CHANGED_KEY = {
  activate: 'policies:bulk.partial.changed.activate',
  deactivate: 'policies:bulk.partial.changed.deactivate',
  delete: 'policies:bulk.partial.changed.delete',
} as const
const PARTIAL_FAILED_KEY = {
  activate: 'policies:bulk.partial.failed.activate',
  deactivate: 'policies:bulk.partial.failed.deactivate',
  delete: 'policies:bulk.partial.failed.delete',
} as const
const LIVE_CHANGED_KEY = {
  activate: 'policies:bulk.live.changed.activate',
  deactivate: 'policies:bulk.live.changed.deactivate',
  delete: 'policies:bulk.live.changed.delete',
} as const
const LIVE_FAILED_KEY = {
  activate: 'policies:bulk.live.failed.activate',
  deactivate: 'policies:bulk.live.failed.deactivate',
  delete: 'policies:bulk.live.failed.delete',
} as const
const LIVE_MIXED_KEY = {
  activate: 'policies:bulk.live.mixed.activate',
  deactivate: 'policies:bulk.live.mixed.deactivate',
  delete: 'policies:bulk.live.mixed.delete',
} as const
const FAILURE_PREFIX_KEY = {
  activate: 'policies:bulk.failure.prefix.activate',
  deactivate: 'policies:bulk.failure.prefix.deactivate',
  delete: 'policies:bulk.failure.prefix.delete',
} as const
const UNKNOWN_ONE_KEY = {
  activate: 'policies:bulk.unknown.leadOne.activate',
  deactivate: 'policies:bulk.unknown.leadOne.deactivate',
  delete: 'policies:bulk.unknown.leadOne.delete',
} as const
const UNKNOWN_MANY_KEY = {
  activate: 'policies:bulk.unknown.leadMany.activate',
  deactivate: 'policies:bulk.unknown.leadMany.deactivate',
  delete: 'policies:bulk.unknown.leadMany.delete',
} as const

export function bulkBusyLabel(action: PolicyBulkAction, count: number): string {
  return i18n.t(count === 1 ? BUSY_KEY[action].one : BUSY_KEY[action].many, { n: count })
}

export function bulkDoneMessage(action: PolicyBulkAction, changedCount: number, notFoundCount = 0): string {
  if (changedCount === 0 && notFoundCount > 0) {
    return notFoundCount === 1 ? i18n.t('policies:bulk.done.alreadyThatOne') : i18n.t('policies:bulk.done.alreadyThoseMany')
  }
  if (changedCount === 0 && action !== 'delete') {
    return action === 'activate' ? i18n.t('policies:bulk.done.alreadyOn') : i18n.t('policies:bulk.done.alreadyOff')
  }
  const base = i18n.t(changedCount === 1 ? DONE_KEY[action].one : DONE_KEY[action].many, { n: changedCount })
  if (notFoundCount > 0) {
    return i18n.t(notFoundCount === 1 ? 'policies:bulk.done.withNotFoundOne' : 'policies:bulk.done.withNotFoundMany', { base, n: notFoundCount })
  }
  return base
}

export function bulkPartialNotice(
  action: PolicyBulkAction,
  changedCount: number,
  failedCount: number,
  notFoundCount = 0,
): string {
  const parts: string[] = []
  if (changedCount > 0) parts.push(i18n.t(PARTIAL_CHANGED_KEY[action], { n: changedCount }))
  parts.push(i18n.t(PARTIAL_FAILED_KEY[action], { n: failedCount }))
  if (notFoundCount > 0) {
    parts.push(i18n.t(notFoundCount === 1 ? 'policies:bulk.partial.notFoundOne' : 'policies:bulk.partial.notFoundMany', { n: notFoundCount }))
  }
  return parts.join(' ')
}

export function bulkLiveSummary(action: PolicyBulkAction, changedCount: number, failedCount: number): string {
  if (failedCount === 0) return i18n.t(LIVE_CHANGED_KEY[action], { n: changedCount })
  if (changedCount === 0) return i18n.t(LIVE_FAILED_KEY[action], { n: failedCount })
  return i18n.t(LIVE_MIXED_KEY[action], { changed: changedCount, failed: failedCount })
}

export function bulkFailureRowText(
  action: PolicyBulkAction,
  result: PolicyBulkFailure['result'],
): string {
  const prefix = i18n.t(FAILURE_PREFIX_KEY[action])
  if (result === 'not_approved') return `${prefix}${i18n.t('policies:bulk.failure.needsApproval')}`
  if (result === 'changed_since_read') return `${prefix}${i18n.t('policies:bulk.failure.changedBySomeone')}`
  return `${prefix}${i18n.t('policies:bulk.failure.saveFailed')}`
}

export function bulkUnknownOutcomeMessage(
  action: PolicyBulkAction,
  count: number,
  refreshFailed = false,
  language?: string,
): string {
  const lng = language ?? i18n.language
  const lead = count === 1 ? i18n.t(UNKNOWN_ONE_KEY[action], { lng }) : i18n.t(UNKNOWN_MANY_KEY[action], { n: count, lng })
  if (refreshFailed) {
    return `${lead} ${i18n.t('policies:bulk.unknown.refreshFailed', { lng })}`
  }
  return `${lead} ${i18n.t('policies:bulk.unknown.reloaded', { lng })}`
}

export function withBulkRefreshFailed(message: string): string {
  const trimmed = message.trim()
  const sep = trimmed.endsWith('.') ? ' ' : '. '
  return `${trimmed}${sep}${i18n.t('policies:bulk.refreshFailed')}`
}
