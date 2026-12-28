import { roleLabels } from '@/libs/workspaces/permissions'
import { daysInRange } from './effective-dates'
import { needsPolicyReadConfirmation } from './read-confirmation'
import { policySeverity } from './severity'
import { getPolicyLifecycle, isPolicyApproved, toDateKey } from './status'
import type { Policy, PolicySeverity } from './types'

export type PolicyLifecycle = ReturnType<typeof getPolicyLifecycle>
export type PolicyLibraryTab = 'all' | 'turn'
export type PolicySortKey = 'updated-desc' | 'updated-asc' | 'name-asc' | 'ending-soon' | 'severity-desc'

export const POLICY_SORT_OPTIONS: { value: PolicySortKey; label: string; appliedLabel: string }[] = [
  { value: 'updated-desc', label: 'Newest changes', appliedLabel: 'newest changes first' },
  { value: 'updated-asc', label: 'Oldest changes', appliedLabel: 'oldest changes first' },
  { value: 'name-asc', label: 'Name A–Z', appliedLabel: 'sorted A–Z' },
  { value: 'ending-soon', label: 'Ending soon', appliedLabel: 'ending soonest' },
  { value: 'severity-desc', label: 'Highest severity', appliedLabel: 'highest severity first' },
]

export const POLICY_STATE_OPTIONS: { value: PolicyLifecycle; label: string }[] = [
  { value: 'active', label: 'On' },
  { value: 'scheduled', label: 'Starts' },
  { value: 'pending', label: 'Waiting' },
  { value: 'rejected', label: 'Sent back' },
  { value: 'draft', label: 'Draft' },
  { value: 'inactive', label: 'Off or ended' },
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

export function getLifecycleEntryLabel(policy: Policy, lifecycle: PolicyLifecycle, now = new Date()): string {
  switch (lifecycle) {
    case 'active':
      return 'On'
    case 'scheduled':
      return 'Starts'
    case 'pending':
      return 'Waiting'
    case 'rejected':
      return 'Sent back'
    case 'draft':
      return 'Draft'
    case 'inactive':
      return isPolicyEnded(policy, now) ? 'Ended' : 'Off'
  }
}

export function getShortStatusWord(policy: Policy, lifecycle: PolicyLifecycle, now = new Date()): string {
  if (lifecycle === 'scheduled' && policy.effectiveFrom) {
    return `Starts ${formatDayMonthKey(policy.effectiveFrom, now)}`
  }
  return getLifecycleEntryLabel(policy, lifecycle, now)
}

export function getAuthorDisplayName(policy: Pick<Policy, 'createdBy' | 'createdByName'>): string {
  return policy.createdByName?.trim() || policy.createdBy.trim() || 'Unknown member'
}

export function getAuthorRoleLabel(policy: Pick<Policy, 'createdByRole'>): string | null {
  if (policy.createdByRole === null) return 'Former member'
  if (!policy.createdByRole) return null
  return roleLabels[policy.createdByRole] ?? null
}

export function getAuthorShortRoleLabel(policy: Pick<Policy, 'createdByRole'>): string | null {
  if (policy.createdByRole === null) return 'Former'
  if (!policy.createdByRole) return null
  return roleLabels[policy.createdByRole] ?? null
}

export type YourTurnReason = {
  kind: 'review' | 'read' | 'ending'
  label: string
}

export function getYourTurnReasons(
  policy: Policy,
  options: { reviewEnabled: boolean; canReview?: boolean; now?: Date },
): YourTurnReason[] {
  const now = options.now ?? new Date()
  const canReview = options.canReview ?? true
  const reasons: YourTurnReason[] = []
  if (canReview) {
    if (options.reviewEnabled) {
      if (policy.status === 'pending') reasons.push({ kind: 'review', label: `Your turn: approve v${policy.version}` })
      else if (policy.status === 'rejected') reasons.push({ kind: 'review', label: 'Your turn: changes requested' })
    }
    const lifecycle = getPolicyLifecycle(policy, now)
    if (lifecycle === 'active' && policy.effectiveUntil) {
      const todayKey = toDateKey(now)
      const daysLeft = daysInRange(todayKey, policy.effectiveUntil) - 1
      if (daysLeft >= 0 && daysLeft <= 14) {
        if (daysLeft === 0) reasons.push({ kind: 'ending', label: 'Your turn: ends today' })
        else if (daysLeft === 1) reasons.push({ kind: 'ending', label: 'Your turn: ends tomorrow' })
        else reasons.push({ kind: 'ending', label: `Your turn: ends in ${daysLeft} days` })
      }
    }
  }
  if (needsPolicyReadConfirmation(policy)) {
    reasons.push({ kind: 'read', label: 'Your turn: read and confirm' })
  }
  return reasons
}

export function getYourTurnReason(
  policy: Policy,
  options: { reviewEnabled: boolean; canReview?: boolean; now?: Date },
): string | null {
  return getYourTurnReasons(policy, options)[0]?.label ?? null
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
  const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric'
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year }).format(date)
}

/** Day-first short date for status spots (e.g. "1 Jan" or "1 Jan 2027"). */
export function formatDayMonthKey(key: string, now = new Date()): string {
  const date = parseDateKey(key)
  if (!date) return key
  const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric'
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year }).format(date)
}

/** Day-first full date for messages (e.g. "1 Jan 2027"). */
export function formatFullDateKey(key: string): string {
  const date = parseDateKey(key)
  if (!date) return key
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(date)
}

export function formatLifecycleDetail(policy: Policy, lifecycle: PolicyLifecycle, now = new Date()): string | null {
  if (lifecycle === 'scheduled' && policy.effectiveFrom) return `starts ${formatShortDateKey(policy.effectiveFrom, now)}`
  if (lifecycle === 'active' && policy.effectiveUntil) return `until ${formatShortDateKey(policy.effectiveUntil, now)}`
  if (lifecycle === 'active' && policy.effectiveFrom) return `since ${formatShortDateKey(policy.effectiveFrom, now)}`
  if (lifecycle === 'inactive' && policy.status === 'active' && policy.effectiveUntil) return `on ${formatShortDateKey(policy.effectiveUntil, now)}`
  return null
}

export function formatEditedDate(value: string, now = new Date()): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'edited recently'
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfThatDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const diffDays = Math.round((startOfToday - startOfThatDay) / 86_400_000)
  if (diffDays === 0) return 'edited today'
  if (diffDays === 1) return 'edited yesterday'
  if (diffDays > 1 && diffDays < 7) return `edited ${diffDays} days ago`
  const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric'
  return `edited ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year }).format(date)}`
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

export function computeFacetCounts(policies: Policy[], workspaceLabels: string[], now = new Date()): PolicyFacetCounts {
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
    const key = policy.ownerId || getAuthorDisplayName(policy)
    const existing = authorMap.get(key)
    if (existing) {
      existing.count += 1
    } else {
      authorMap.set(key, {
        id: key,
        name: getAuthorDisplayName(policy),
        role: getAuthorShortRoleLabel(policy),
        isFormer: policy.createdByRole === null,
        avatarUrl: policy.createdByAvatarUrl,
        count: 1,
      })
    }
  }

  const authors = Array.from(authorMap.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  return { total: policies.length, states, labels, severities, authors }
}

export function getAuthorKey(policy: Policy): string {
  return policy.ownerId || getAuthorDisplayName(policy)
}

export function parsePolicySort(value: string | null): PolicySortKey {
  return POLICY_SORT_OPTIONS.some((option) => option.value === value) ? (value as PolicySortKey) : 'updated-desc'
}

/** Upcoming end dates soonest first, then no end date, then ended policies most recent first. */
function compareEndingSoon(a: Policy, b: Policy, todayKey: string): number {
  const rank = (policy: Policy) => (!policy.effectiveUntil ? 1 : policy.effectiveUntil < todayKey ? 2 : 0)
  const group = rank(a)
  const byEnd = (a.effectiveUntil ?? '').localeCompare(b.effectiveUntil ?? '')
  return group - rank(b) || (group === 2 ? -byEnd : byEnd) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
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
  },
): Policy[] {
  const now = options.now ?? new Date()
  const canReview = options.canReview ?? true
  const search = options.query.trim().toLocaleLowerCase()

  const filtered = policies.filter((policy) => {
    if (options.tab === 'turn' && !isYourTurn(policy, { reviewEnabled: options.reviewEnabled, canReview, now })) return false
    if (options.status && getPolicyLifecycle(policy, now) !== options.status) return false
    if (options.labels.length > 0 && !options.labels.some((label) => policy.labels.includes(label))) return false
    if (options.severities.length > 0 && !options.severities.includes(policySeverity(policy))) return false
    if (options.authors.length > 0 && !options.authors.includes(getAuthorKey(policy))) return false
    if (search) {
      const haystack = [
        policy.name,
        policy.description,
        ...policy.labels,
        getAuthorDisplayName(policy),
        getAuthorRoleLabel(policy) ?? '',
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
        return Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || a.name.localeCompare(b.name)
      case 'name-asc':
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      case 'ending-soon':
        return compareEndingSoon(a, b, toDateKey(now))
      case 'severity-desc':
        return severityRank[policySeverity(b)] - severityRank[policySeverity(a)] || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      case 'updated-desc':
      default:
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.name.localeCompare(b.name)
    }
  })
}
