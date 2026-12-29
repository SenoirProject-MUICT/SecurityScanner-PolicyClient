import i18n from '../i18n/index.ts'
import { compareNames, compareText, formatDayMonthAutoYear, formatDayMonthYear, formatMonthDayAutoYear } from '../format/index.ts'

/** Texts read through the active language, so a language switch re-renders them (React Compiler memoizes by argument). */
function policyText(language?: string) {
  return i18n.getFixedT<'policies'>(language ?? i18n.language, 'policies')
}
import { daysInRange } from './effective-dates'
import { needsPolicyReadConfirmation } from './read-confirmation'
import { policySeverity } from './severity'
import { getPolicyLifecycle, isPolicyApproved, toDateKey } from './status'
import type { Policy, PolicySeverity } from './types'

export type PolicyLifecycle = ReturnType<typeof getPolicyLifecycle>
export type PolicyLibraryTab = 'all' | 'turn'
export type PolicySortKey = 'updated-desc' | 'updated-asc' | 'name-asc' | 'ending-soon' | 'severity-desc'

export const POLICY_SORT_OPTIONS: { value: PolicySortKey }[] = [
  { value: 'updated-desc' },
  { value: 'updated-asc' },
  { value: 'name-asc' },
  { value: 'ending-soon' },
  { value: 'severity-desc' },
]

const SORT_LABEL_KEY = {
  'updated-desc': 'library.sort.updatedDesc',
  'updated-asc': 'library.sort.updatedAsc',
  'name-asc': 'library.sort.nameAsc',
  'ending-soon': 'library.sort.endingSoon',
  'severity-desc': 'library.sort.severityDesc',
} as const
const SORT_APPLIED_KEY = {
  'updated-desc': 'library.sort.updatedDescApplied',
  'updated-asc': 'library.sort.updatedAscApplied',
  'name-asc': 'library.sort.nameAscApplied',
  'ending-soon': 'library.sort.endingSoonApplied',
  'severity-desc': 'library.sort.severityDescApplied',
} as const
const STATE_LABEL_KEY = {
  active: 'status.word.on',
  scheduled: 'status.word.starts',
  pending: 'status.word.waiting',
  rejected: 'status.word.sentBack',
  draft: 'status.word.draft',
  inactive: 'status.word.offOrEnded',
} as const

export function policySortLabel(value: PolicySortKey, language?: string): string {
  return policyText(language)(SORT_LABEL_KEY[value])
}

export function policySortAppliedLabel(value: PolicySortKey, language?: string): string {
  return policyText(language)(SORT_APPLIED_KEY[value])
}

export function policyStateLabel(value: PolicyLifecycle, language?: string): string {
  return policyText(language)(STATE_LABEL_KEY[value])
}

export const POLICY_STATE_OPTIONS: { value: PolicyLifecycle }[] = [
  { value: 'active' },
  { value: 'scheduled' },
  { value: 'pending' },
  { value: 'rejected' },
  { value: 'draft' },
  { value: 'inactive' },
]

const severityRank: Record<PolicySeverity, number> = { low: 0, medium: 1, high: 2 }

/** True when an approved policy's end date is before today (whether On or Off). */
export function isPolicyEnded(policy: Policy, now = new Date()): boolean {
  return isPolicyApproved(policy) && Boolean(policy.effectiveUntil && policy.effectiveUntil < toDateKey(now))
}

/** True when a policy can be turned on or off directly from the list. */
export function canTogglePolicyOnList(policy: Policy, now = new Date()): boolean {
  return isPolicyApproved(policy) && !isPolicyEnded(policy, now)
}

export function getLifecycleEntryLabel(policy: Policy, lifecycle: PolicyLifecycle, now = new Date(), language?: string): string {
  const t = policyText(language)
  switch (lifecycle) {
    case 'active':
      return t('status.word.on')
    case 'scheduled':
      return t('status.word.starts')
    case 'pending':
      return t('status.word.waiting')
    case 'rejected':
      return t('status.word.sentBack')
    case 'draft':
      return t('status.word.draft')
    case 'inactive':
      return isPolicyEnded(policy, now) ? t('status.word.ended') : t('status.word.off')
  }
}

export function getShortStatusWord(policy: Policy, lifecycle: PolicyLifecycle, now = new Date(), language?: string): string {
  const t = policyText(language)
  if (lifecycle === 'scheduled' && policy.effectiveFrom) {
    return t('status.word.startsOn', { date: formatDayMonthKey(policy.effectiveFrom, now) })
  }
  return getLifecycleEntryLabel(policy, lifecycle, now, language)
}

export function getAuthorDisplayName(policy: Pick<Policy, 'createdBy' | 'createdByName'>, language?: string): string {
  return policy.createdByName?.trim() || policy.createdBy.trim() || policyText(language)('library.author.unknown')
}

function translatedRole(role: string, language?: string): string | null {
  const t = policyText(language)
  if (role === 'owner') return t('roles.owner')
  if (role === 'security_admin') return t('roles.securityAdmin')
  if (role === 'reviewer') return t('roles.reviewer')
  return null
}

export function getAuthorRoleLabel(policy: Pick<Policy, 'createdByRole'>, language?: string): string | null {
  if (policy.createdByRole === null) return policyText(language)('library.author.formerMember')
  if (!policy.createdByRole) return null
  return translatedRole(policy.createdByRole, language)
}

export function getAuthorShortRoleLabel(policy: Pick<Policy, 'createdByRole'>, language?: string): string | null {
  if (policy.createdByRole === null) return policyText(language)('library.author.former')
  if (!policy.createdByRole) return null
  return translatedRole(policy.createdByRole, language)
}

export type YourTurnReason = {
  kind: 'review' | 'read' | 'ending'
  label: string
}

export function getYourTurnReasons(
  policy: Policy,
  options: { reviewEnabled: boolean; canReview?: boolean; now?: Date },
  language?: string,
): YourTurnReason[] {
  const t = policyText(language)
  const now = options.now ?? new Date()
  const canReview = options.canReview ?? true
  const reasons: YourTurnReason[] = []
  if (canReview) {
    if (options.reviewEnabled) {
      if (policy.status === 'pending') reasons.push({ kind: 'review', label: t('library.yourTurn.approve', { version: policy.version }) })
      else if (policy.status === 'rejected') reasons.push({ kind: 'review', label: t('library.yourTurn.changesRequested') })
    }
    const lifecycle = getPolicyLifecycle(policy, now)
    if (lifecycle === 'active' && policy.effectiveUntil) {
      const todayKey = toDateKey(now)
      const daysLeft = daysInRange(todayKey, policy.effectiveUntil) - 1
      if (daysLeft >= 0 && daysLeft <= 14) {
        if (daysLeft === 0) reasons.push({ kind: 'ending', label: t('library.yourTurn.endsToday') })
        else if (daysLeft === 1) reasons.push({ kind: 'ending', label: t('library.yourTurn.endsTomorrow') })
        else reasons.push({ kind: 'ending', label: t('library.yourTurn.endsInDays', { days: daysLeft }) })
      }
    }
  }
  if (needsPolicyReadConfirmation(policy)) {
    reasons.push({ kind: 'read', label: t('library.yourTurn.readAndConfirm') })
  }
  return reasons
}

export function getYourTurnReason(
  policy: Policy,
  options: { reviewEnabled: boolean; canReview?: boolean; now?: Date },
  language?: string,
): string | null {
  return getYourTurnReasons(policy, options, language)[0]?.label ?? null
}

export function isYourTurn(
  policy: Policy,
  options: { reviewEnabled: boolean; canReview?: boolean; now?: Date },
): boolean {
  return getYourTurnReasons(policy, options).length > 0
}

export function getPolicyExcerpt(description: string): string {
  return description.replace(/\s+/g, ' ').trim()
}

function parseDateKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

export function formatShortDateKey(key: string, now = new Date()): string {
  const date = parseDateKey(key)
  if (!date) return key
  return formatMonthDayAutoYear(date, now)
}

/** Day-first short date for status spots (e.g. "1 Jan" or "1 Jan 2027"). */
export function formatDayMonthKey(key: string, now = new Date()): string {
  const date = parseDateKey(key)
  if (!date) return key
  return formatDayMonthAutoYear(date, now)
}

/** Day-first full date for messages (e.g. "1 Jan 2027"). */
export function formatFullDateKey(key: string): string {
  const date = parseDateKey(key)
  if (!date) return key
  return formatDayMonthYear(date)
}

export function formatLifecycleDetail(policy: Policy, lifecycle: PolicyLifecycle, now = new Date(), language?: string): string | null {
  const t = policyText(language)
  if (lifecycle === 'scheduled' && policy.effectiveFrom) return t('library.lifecycleDetail.starts', { date: formatShortDateKey(policy.effectiveFrom, now) })
  if (lifecycle === 'active' && policy.effectiveUntil) return t('library.lifecycleDetail.until', { date: formatShortDateKey(policy.effectiveUntil, now) })
  if (lifecycle === 'active' && policy.effectiveFrom) return t('library.lifecycleDetail.since', { date: formatShortDateKey(policy.effectiveFrom, now) })
  if (lifecycle === 'inactive' && policy.status === 'active' && policy.effectiveUntil) return t('library.lifecycleDetail.on', { date: formatShortDateKey(policy.effectiveUntil, now) })
  return null
}

export function formatEditedDate(value: string, now = new Date(), language?: string): string {
  const t = policyText(language)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return t('library.edited.recently')
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfThatDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const diffDays = Math.round((startOfToday - startOfThatDay) / 86_400_000)
  if (diffDays === 0) return t('library.edited.today')
  if (diffDays === 1) return t('library.edited.yesterday')
  if (diffDays > 1 && diffDays < 7) return t('library.edited.daysAgo', { days: diffDays })
  return t('library.edited.on', { date: formatMonthDayAutoYear(date, now) })
}

export interface AuthorFacet {
  id: string
  name: string
  role: string | null
  isFormer: boolean
  avatarUrl?: string | null
  count: number
}

export interface PolicyFacetCounts {
  total: number
  states: Record<PolicyLifecycle, number>
  labels: Record<string, number>
  severities: Record<PolicySeverity, number>
  authors: AuthorFacet[]
}

export function computeFacetCounts(policies: Policy[], workspaceLabels: string[], now = new Date(), language?: string): PolicyFacetCounts {
  const states: Record<PolicyLifecycle, number> = {
    active: 0,
    scheduled: 0,
    pending: 0,
    rejected: 0,
    draft: 0,
    inactive: 0,
  }
  const labels: Record<string, number> = {}
  for (const label of workspaceLabels) labels[label] = 0
  const authorMap = new Map<string, AuthorFacet>()
  const severities: Record<PolicySeverity, number> = { low: 0, medium: 0, high: 0 }

  for (const policy of policies) {
    states[getPolicyLifecycle(policy, now)] += 1
    severities[policySeverity(policy)] += 1
    for (const label of policy.labels) {
      labels[label] = (labels[label] ?? 0) + 1
    }
    const key = getAuthorKey(policy, language)
    const existing = authorMap.get(key)
    if (existing) {
      existing.count += 1
    } else {
      authorMap.set(key, {
        id: key,
        name: getAuthorDisplayName(policy, language),
        role: getAuthorShortRoleLabel(policy, language),
        isFormer: policy.createdByRole === null,
        avatarUrl: policy.createdByAvatarUrl,
        count: 1,
      })
    }
  }

  const authors = Array.from(authorMap.values()).sort((a, b) => b.count - a.count || compareNames(a.name, b.name))
  return { total: policies.length, states, labels, severities, authors }
}

export function getAuthorKey(policy: Policy, language?: string): string {
  return policy.ownerId || getAuthorDisplayName(policy, language)
}

export function parsePolicySort(value: string | null): PolicySortKey {
  return POLICY_SORT_OPTIONS.some((option) => option.value === value) ? (value as PolicySortKey) : 'updated-desc'
}

export function filterAndSortPolicies(
  policies: Policy[],
  options: {
    tab: PolicyLibraryTab
    query: string
    status: string
    labels: string[]
    authors: string[]
    severities: string[]
    sort: PolicySortKey
    reviewEnabled: boolean
    canReview?: boolean
    now?: Date
    language?: string
  },
): Policy[] {
  const now = options.now ?? new Date()
  const canReview = options.canReview ?? true
  const language = options.language
  const search = options.query.trim().toLocaleLowerCase()

  const filtered = policies.filter((policy) => {
    if (options.tab === 'turn' && !isYourTurn(policy, { reviewEnabled: options.reviewEnabled, canReview, now })) return false
    if (options.status && getPolicyLifecycle(policy, now) !== options.status) return false
    if (options.labels.length > 0 && !options.labels.some((label) => policy.labels.includes(label))) return false
    if (options.severities.length > 0 && !options.severities.includes(policySeverity(policy))) return false
    if (options.authors.length > 0 && !options.authors.includes(getAuthorKey(policy, language))) return false
    if (search) {
      const haystack = [
        policy.name,
        policy.description,
        ...policy.labels,
        getAuthorDisplayName(policy, language),
        getAuthorRoleLabel(policy, language) ?? '',
      ]
        .join(' ')
        .toLocaleLowerCase()
      if (!haystack.includes(search)) return false
    }
    return true
  })

  return filtered.sort((a, b) => {
    switch (options.sort) {
      case 'updated-asc':
        return Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || compareNames(a.name, b.name)
      case 'name-asc':
        return compareNames(a.name, b.name)
      case 'ending-soon': {
        const aEnd = a.effectiveUntil ?? '9999-12-31'
        const bEnd = b.effectiveUntil ?? '9999-12-31'
        if (aEnd !== bEnd) return compareText(aEnd, bEnd)
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      }
      case 'severity-desc':
        return severityRank[policySeverity(b)] - severityRank[policySeverity(a)] || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      case 'updated-desc':
      default:
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || compareNames(a.name, b.name)
    }
  })
}
