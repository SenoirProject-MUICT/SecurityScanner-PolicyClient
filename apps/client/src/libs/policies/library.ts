import { roleLabels } from '@/libs/workspaces/permissions'
import { daysInRange } from './effective-dates'
import { policySeverity } from './severity'
import { getPolicyLifecycle, toDateKey } from './status'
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
  { value: 'active', label: 'Applies now' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'pending', label: 'Waiting for approval' },
  { value: 'rejected', label: 'Changes requested' },
  { value: 'draft', label: 'Drafts' },
  { value: 'inactive', label: 'Off or ended' },
]

const severityRank: Record<PolicySeverity, number> = { low: 0, medium: 1, high: 2 }

export function getLifecycleEntryLabel(policy: Policy, lifecycle: PolicyLifecycle): string {
  switch (lifecycle) {
    case 'active':
      return 'Applies now'
    case 'scheduled':
      return 'Scheduled'
    case 'pending':
      return 'Waiting for approval'
    case 'rejected':
      return 'Changes requested'
    case 'draft':
      return 'Draft'
    case 'inactive':
      return policy.status === 'active' && policy.effectiveUntil ? 'Ended' : 'Off'
  }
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

export function getYourTurnReason(
  policy: Policy,
  options: { reviewEnabled: boolean; now?: Date },
): string | null {
  const now = options.now ?? new Date()
  if (options.reviewEnabled) {
    if (policy.status === 'pending') return `Your turn: approve v${policy.version}`
    if (policy.status === 'rejected') return 'Your turn: changes requested'
  }
  const lifecycle = getPolicyLifecycle(policy, now)
  if (lifecycle === 'active' && policy.effectiveUntil) {
    const todayKey = toDateKey(now)
    const daysLeft = daysInRange(todayKey, policy.effectiveUntil) - 1
    if (daysLeft >= 0 && daysLeft <= 14) {
      if (daysLeft === 0) return 'Your turn: ends today'
      if (daysLeft === 1) return 'Your turn: ends tomorrow'
      return `Your turn: ends in ${daysLeft} days`
    }
  }
  return null
}

export function isYourTurn(policy: Policy, options: { reviewEnabled: boolean; now?: Date }): boolean {
  return getYourTurnReason(policy, options) !== null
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
    now?: Date
  },
): Policy[] {
  const now = options.now ?? new Date()
  const search = options.query.trim().toLocaleLowerCase()

  const filtered = policies.filter((policy) => {
    if (options.tab === 'turn' && !isYourTurn(policy, { reviewEnabled: options.reviewEnabled, now })) return false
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
