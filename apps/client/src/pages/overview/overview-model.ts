/**
 * Pure helpers for the Overview sections: labelled status rows, Coming up dates and the
 * Needs attention counts. No React, no hooks, no app imports.
 */

export type LifecycleStatus = 'active' | 'scheduled' | 'pending' | 'rejected' | 'inactive' | 'draft'

export type PolicySummary = {
  id: string
  name: string
  lifecycle: LifecycleStatus
  effectiveFrom: string | null
  effectiveUntil: string | null
  ownerId: string
  createdBy: string
  updatedAt: string
  submittedAt?: string | null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

export function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function parseDateKey(key: string) {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}

export function dateKeyLabel(key: string) {
  const date = parseDateKey(key)
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`
}

export function addDaysToKey(key: string, days: number) {
  const date = parseDateKey(key)
  date.setDate(date.getDate() + days)
  return localDateKey(date)
}

export const STATUS_ORDER: readonly LifecycleStatus[] = ['active', 'pending', 'draft', 'rejected', 'inactive', 'scheduled']
export const STATUS_LABELS: Record<LifecycleStatus, string> = {
  active: 'Active',
  pending: 'Pending approval',
  draft: 'Draft',
  rejected: 'Rejected',
  inactive: 'Inactive',
  scheduled: 'Scheduled',
}

export type StatusRow = { status: LifecycleStatus; label: string; count: number; percent: number }

/** One row per status people can act on, in the report's order. Review statuses need review on. */
export function buildStatusRows(policies: readonly Pick<PolicySummary, 'lifecycle'>[], reviewEnabled: boolean): StatusRow[] {
  const total = policies.length
  return STATUS_ORDER
    .filter((status) => reviewEnabled || (status !== 'pending' && status !== 'rejected'))
    .map((status) => {
      const count = policies.filter((policy) => policy.lifecycle === status).length
      return { status, label: STATUS_LABELS[status], count, percent: total ? Math.round((count / total) * 100) : 0 }
    })
}

export type ComingUpEvent = {
  key: string
  policyId: string
  name: string
  dateKey: string
  dateLabel: string
  kind: 'Starts' | 'Ends'
  detail: string
}

/** Start and end dates from today through the next `days` days, earliest first. */
export function buildComingUp(policies: readonly PolicySummary[], todayKey: string, days = 30): ComingUpEvent[] {
  const lastKey = addDaysToKey(todayKey, days)
  const events: ComingUpEvent[] = []
  for (const policy of policies) {
    // An inactive or rejected policy will not take effect without being switched back on or re-approved.
    if (policy.lifecycle === 'inactive' || policy.lifecycle === 'rejected') continue
    for (const [kind, dateKey] of [['Starts', policy.effectiveFrom], ['Ends', policy.effectiveUntil]] as const) {
      if (!dateKey || dateKey < todayKey || dateKey > lastKey) continue
      const detail = kind === 'Starts' && policy.lifecycle === 'draft' ? 'Starts · still a draft'
        : kind === 'Starts' && policy.lifecycle === 'pending' ? 'Starts · waiting for approval'
          : kind
      events.push({ key: `${policy.id}-${kind.toLowerCase()}-${dateKey}`, policyId: policy.id, name: policy.name, dateKey, dateLabel: dateKeyLabel(dateKey), kind, detail })
    }
  }
  return events.sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind))
}

export type AttentionKey = 'approval' | 'changes' | 'drafts' | 'dates' | 'pull-requests' | 'sync' | 'invitations'
export type AttentionItem = { key: AttentionKey; count: number; hot?: boolean }

export type AttentionInput = {
  reviewEnabled: boolean
  pendingCount: number
  rejectedOwnCount: number
  draftOwnCount: number
  upcomingSoonCount: number
  failingPullRequests: number
  failedSyncRepositories: number
  invitedCount: number
  canSeeInvitations: boolean
}

/** Only rows with a count above zero appear, in the order of the Overview report (A1). */
export function buildAttentionItems(input: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = []
  if (input.pendingCount > 0) items.push({ key: 'approval', count: input.pendingCount })
  if (input.rejectedOwnCount > 0) items.push({ key: 'changes', count: input.rejectedOwnCount })
  if (input.draftOwnCount > 0) items.push({ key: 'drafts', count: input.draftOwnCount })
  if (input.upcomingSoonCount > 0) items.push({ key: 'dates', count: input.upcomingSoonCount })
  if (input.failingPullRequests > 0) items.push({ key: 'pull-requests', count: input.failingPullRequests, hot: true })
  if (input.failedSyncRepositories > 0) items.push({ key: 'sync', count: input.failedSyncRepositories, hot: true })
  if (input.canSeeInvitations && input.invitedCount > 0) items.push({ key: 'invitations', count: input.invitedCount })
  return items
}

export function attentionCount(input: AttentionInput) {
  return buildAttentionItems(input).reduce((sum, item) => sum + item.count, 0)
}

type PullRequestLike = { state?: string; checksState: 'success' | 'failure' | 'pending' | null; updatedAt: string }

const checkPriority = (state: PullRequestLike['checksState']) => state === 'failure' ? 0 : state === 'pending' ? 1 : state === 'success' ? 2 : 3

/** Open pull requests with failing checks first, then running, passing, and unknown; newest first inside each group. */
export function sortOpenPullRequests<T extends PullRequestLike>(requests: readonly T[]): T[] {
  return [...requests].sort((a, b) => checkPriority(a.checksState) - checkPriority(b.checksState) || b.updatedAt.localeCompare(a.updatedAt))
}

export function failedSyncRepositoryCount(connections: readonly { syncError: string | null; repositories: readonly { syncStatus: string }[] }[]) {
  return connections.reduce((sum, connection) => {
    const failed = connection.repositories.filter((repository) => repository.syncStatus === 'failed').length
    return sum + (failed || (connection.syncError ? 1 : 0))
  }, 0)
}
