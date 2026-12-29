import type { StatusKind } from '../../components/status-label.tsx'
import i18n from '../../libs/i18n/index.ts'
import { compareNames, formatCount, formatDayMonth, formatMonthShort } from '../../libs/format/index.ts'
import type { OverviewNeeds } from '../../libs/overview/types.ts'
import { canActOnPullRequests } from '../../libs/workspaces/permissions.ts'

/**
 * Pure helpers for the Overview page ("A. What needs you first").
 * No React, no hooks, no app store imports so unit tests can import directly.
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

export function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function parseDateKey(key: string) {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}

export function dateKeyLabel(key: string) {
  return formatDayMonth(parseDateKey(key))
}

export function addDaysToKey(key: string, days: number) {
  const date = parseDateKey(key)
  date.setDate(date.getDate() + days)
  return localDateKey(date)
}

export function daysBetweenKeys(fromKey: string, toKey: string): number {
  const [y1, m1, d1] = fromKey.split('-').map(Number)
  const [y2, m2, d2] = toKey.split('-').map(Number)
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000)
}

export function formatAgeDays(days: number | null | undefined, language?: string): string {
  const tr = text(language)
  if (days === null || days === undefined) return ''
  if (days <= 0) return tr('policies:overview.model.age.today')
  return days === 1 ? tr('policies:overview.model.age.one') : tr('policies:overview.model.age.many', { n: days })
}

export type NeedRowKey =
  | 'reviews'
  | 'scanner'
  | 'blocked'
  | 'failed'
  | 'approve'
  | 'ending'
  | 'drafts'
  | 'invites'

export type NeedRowTone = 'warn' | 'bad' | 'mut'

export type NeedRow = {
  key: NeedRowKey
  tone: NeedRowTone
  title: string
  detailParts: string[]
  severity?: 'critical' | 'high' | 'medium' | 'low' | null
  hasTypeSafeKeyMissing?: boolean
  typeSafeDetailPrefix?: string
  typeSafeDetailSuffix?: string
  actionLabel: string
  href: string
}

const SCANNER_REASON_SHORT: Record<string, () => string> = {
  intent_key_missing: () => i18n.t('policies:overview.model.reason.intentKeyMissing'),
  record_upload_missing: () => i18n.t('policies:overview.model.reason.recordUploadMissing'),
  record_unreadable: () => i18n.t('policies:overview.model.reason.recordUnreadable'),
  job_file_invalid: () => i18n.t('policies:overview.model.reason.jobFileInvalid'),
  scanner_action_unavailable: () => i18n.t('policies:overview.model.reason.actionUnavailable'),
  action_not_pinned: () => i18n.t('policies:overview.model.reason.actionNotPinned'),
  shallow_checkout: () => i18n.t('policies:overview.model.reason.shallowCheckout'),
  app_access_lost: () => i18n.t('policies:overview.model.reason.appAccessLost'),
  workflow_missing: () => i18n.t('policies:overview.model.reason.workflowMissing'),
  workflow_only_on_branch: () => i18n.t('policies:overview.model.reason.workflowOnlyOnBranch'),
  base_changed: () => i18n.t('policies:overview.model.reason.baseChanged'),
  last_run_errored: () => i18n.t('policies:overview.model.reason.lastRunErrored'),
  skill_outside_scan_paths: () => i18n.t('policies:overview.model.reason.skillOutsideScanPaths'),
}

function normalizeSeverity(value: string | null | undefined): NeedRow['severity'] {
  if (!value) return null
  const lower = value.toLowerCase()
  if (lower === 'critical' || lower === 'high' || lower === 'medium' || lower === 'low') return lower
  return null
}

function text(language?: string) {
  const lng = language ?? i18n.language
  return (key: string, opts?: Record<string, unknown>) => (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(key, { ...(opts ?? {}), lng })
}

function moreSuffix(shown: number, total: number): string | null {
  const rest = total - shown
  return rest > 0 ? i18n.t('policies:overview.model.more', { n: rest }) : null
}

/** Builds ordered "Needs you" / "Good to know" rows from `/overview`. Never hints at omitted roles. */
export function buildNeedRows(
  needs: OverviewNeeds,
  options: { workspaceId: string; role: 'owner' | 'security_admin' | 'reviewer' | null | undefined },
): NeedRow[] {
  const { workspaceId, role } = options
  const base = `/${encodeURIComponent(workspaceId)}`
  const isReviewer = role === 'reviewer'
  const rows: NeedRow[] = []
  const open = i18n.t('policies:overview.model.action.open')

  if (needs.reviews && needs.reviews.count > 0) {
    const { count, oldest_days: oldestDays, sample } = needs.reviews
    const parts: string[] = []
    if (oldestDays !== null && oldestDays !== undefined) {
      const age = formatAgeDays(oldestDays)
      parts.push(count > 1 ? i18n.t('policies:overview.model.oldest', { age }) : age)
    }
    if (sample) {
      const prRef = sample.pr_number ? `${sample.repository_name} #${sample.pr_number}` : sample.repository_name
      parts.push(prRef)
    }
    rows.push({
      key: 'reviews',
      tone: 'warn',
      title: i18n.t(count === 1 ? 'policies:overview.model.reviews.one' : 'policies:overview.model.reviews.many', { n: formatCount(count) }),
      detailParts: parts,
      severity: normalizeSeverity(sample?.suggested_severity),
      actionLabel: i18n.t('policies:overview.model.action.review'),
      href: sample ? `${base}/security-reviews/${encodeURIComponent(sample.review_id)}` : `${base}/security-reviews`,
    })
  }

  if (needs.scanner.count > 0) {
    const { count, items } = needs.scanner
    const first = items[0]
    const parts: string[] = []
    let hasTypeSafeKeyMissing = false
    let typeSafeDetailPrefix: string | undefined
    let typeSafeDetailSuffix: string | undefined

    if (first) {
      if (first.problem_code === 'intent_key_missing') {
        hasTypeSafeKeyMissing = true
        typeSafeDetailPrefix = first.repository_name
        typeSafeDetailSuffix = isReviewer ? i18n.t('policies:overview.model.adminFix') : undefined
      } else {
        const reason = first.problem_code ? SCANNER_REASON_SHORT[first.problem_code]?.() : undefined
        parts.push(reason ? `${first.repository_name} · ${reason}` : first.repository_name)
        if (isReviewer) parts.push(i18n.t('policies:overview.model.adminFix'))
      }
      const rest = moreSuffix(1, count)
      if (rest) parts.push(rest)
    }

    rows.push({
      key: 'scanner',
      tone: 'warn',
      title: i18n.t(count === 1 ? 'policies:overview.model.scanner.one' : 'policies:overview.model.scanner.many', { n: formatCount(count) }),
      detailParts: parts,
      hasTypeSafeKeyMissing,
      typeSafeDetailPrefix,
      typeSafeDetailSuffix,
      actionLabel: isReviewer ? open : i18n.t('policies:overview.model.action.fix'),
      href: first
        ? isReviewer
          ? `${base}/repositories/${encodeURIComponent(first.repository_id)}`
          : `${base}/repositories/${encodeURIComponent(first.repository_id)}/scanner-setup`
        : `${base}/repositories`,
    })
  }

  if (needs.blocked.count > 0) {
    const { count, items } = needs.blocked
    const parts = items.slice(0, 2).map((item) => `${item.repository_name} #${item.pr_number}`)
    const rest = moreSuffix(Math.min(2, items.length), count)
    if (rest) parts.push(rest)
    const single = count === 1 && items[0]
    rows.push({
      key: 'blocked',
      tone: 'bad',
      title: i18n.t(count === 1 ? 'policies:overview.model.blocked.one' : 'policies:overview.model.blocked.many', { n: formatCount(count) }),
      detailParts: parts,
      actionLabel: open,
      href: single
        ? `${base}/repositories/${encodeURIComponent(single.repository_id)}/${encodeURIComponent(single.merge_request_id)}`
        : `${base}/repositories`,
    })
  }

  if (needs.failed.count > 0) {
    const { count, items } = needs.failed
    const first = items[0]
    const parts = items.slice(0, 2).map((item) => `${item.repository_name} #${item.pr_number}`)
    const rest = moreSuffix(Math.min(2, items.length), count)
    if (rest) parts.push(rest)
    rows.push({
      key: 'failed',
      tone: 'bad',
      title: i18n.t(count === 1 ? 'policies:overview.model.failed.one' : 'policies:overview.model.failed.many', { n: formatCount(count) }),
      detailParts: parts,
      actionLabel: first && canActOnPullRequests(role) ? i18n.t('policies:overview.model.action.scanAgain') : open,
      href: first
        ? `${base}/repositories/${encodeURIComponent(first.repository_id)}/${encodeURIComponent(first.merge_request_id)}?tab=pipeline`
        : `${base}/repositories`,
    })
  }

  if (needs.approve && needs.approve.count > 0) {
    const { count, oldest_days: oldestDays, items } = needs.approve
    const parts: string[] = []
    if (oldestDays !== null && oldestDays !== undefined) {
      const age = formatAgeDays(oldestDays)
      parts.push(count > 1 ? i18n.t('policies:overview.model.oldest', { age }) : age)
    }
    if (items[0]) parts.push(items[0].name)
    const rest = moreSuffix(items[0] ? 1 : 0, count)
    if (rest && count > 2) parts.push(rest)
    const single = count === 1 && items[0]
    rows.push({
      key: 'approve',
      tone: 'warn',
      title: i18n.t(count === 1 ? 'policies:overview.model.approve.one' : 'policies:overview.model.approve.many', { n: formatCount(count) }),
      detailParts: parts,
      actionLabel: open,
      href: single ? `${base}/policies/${encodeURIComponent(single.id)}` : `${base}/policies?status=pending`,
    })
  }

  if (needs.ending.count > 0) {
    const { count, items } = needs.ending
    const parts = items.slice(0, 2).map((item) => `${item.name}, ${dateKeyLabel(item.effective_until)}`)
    const rest = moreSuffix(Math.min(2, items.length), count)
    if (rest) parts.push(rest)
    const single = count === 1 && items[0]
    rows.push({
      key: 'ending',
      tone: 'warn',
      title: i18n.t(count === 1 ? 'policies:overview.model.ending.one' : 'policies:overview.model.ending.many', { n: formatCount(count) }),
      detailParts: parts,
      actionLabel: open,
      href: single ? `${base}/policies/${encodeURIComponent(single.id)}` : `${base}/policies?view=calendar`,
    })
  }

  if (needs.drafts && needs.drafts.count > 0) {
    const { count, items } = needs.drafts
    const parts = items.slice(0, 2).map((item) => item.name)
    const rest = moreSuffix(Math.min(2, items.length), count)
    if (rest) parts.push(rest)
    const single = count === 1 && items[0]
    rows.push({
      key: 'drafts',
      tone: 'mut',
      title: i18n.t(count === 1 ? 'policies:overview.model.drafts.one' : 'policies:overview.model.drafts.many', { n: formatCount(count) }),
      detailParts: parts,
      actionLabel: open,
      href: single ? `${base}/policies/${encodeURIComponent(single.id)}` : `${base}/policies?status=draft`,
    })
  }

  if (needs.invites && needs.invites.count > 0) {
    const { count, items } = needs.invites
    const parts = items.slice(0, 2).map((item) => {
      const label = item.email ?? i18n.t('policies:overview.model.invitation')
      return `${label}, ${formatAgeDays(item.age_days)}`
    })
    const rest = moreSuffix(Math.min(2, items.length), count)
    if (rest) parts.push(rest)
    rows.push({
      key: 'invites',
      tone: 'mut',
      title: i18n.t(count === 1 ? 'policies:overview.model.invites.one' : 'policies:overview.model.invites.many', { n: formatCount(count) }),
      detailParts: parts,
      actionLabel: open,
      href: `${base}/workspace-management?section=members`,
    })
  }

  return rows
}

export type PolicyBarPart = {
  key: LifecycleStatus
  label: string
  tone: string
  status: StatusKind
  value: number
  filterStatus: LifecycleStatus
}

/** Parts for the Overview Policies SplitBar using the agreed plain policy state words. */
export function buildPolicyBarParts(
  policies: readonly Pick<PolicySummary, 'lifecycle'>[],
  reviewEnabled: boolean,
): PolicyBarPart[] {
  const counts: Record<LifecycleStatus, number> = {
    active: 0,
    scheduled: 0,
    pending: 0,
    draft: 0,
    rejected: 0,
    inactive: 0,
  }
  for (const policy of policies) {
    counts[policy.lifecycle] = (counts[policy.lifecycle] ?? 0) + 1
  }

  const parts: PolicyBarPart[] = [
    { key: 'active', label: i18n.t('policies:overview.model.bar.active'), tone: 'allow', status: 'on', value: counts.active, filterStatus: 'active' },
    { key: 'scheduled', label: i18n.t('policies:overview.model.bar.startsLater'), tone: 'later', status: 'later', value: counts.scheduled, filterStatus: 'scheduled' },
  ]
  if (reviewEnabled) {
    parts.push({ key: 'pending', label: i18n.t('policies:overview.model.bar.waiting'), tone: 'review', status: 'wait', value: counts.pending, filterStatus: 'pending' })
  }
  parts.push({ key: 'draft', label: i18n.t('policies:overview.model.bar.draft'), tone: 'draft', status: 'draft', value: counts.draft, filterStatus: 'draft' })
  if (reviewEnabled && counts.rejected > 0) {
    parts.push({ key: 'rejected', label: i18n.t('policies:overview.model.bar.sentBack'), tone: 'block', status: 'attn', value: counts.rejected, filterStatus: 'rejected' })
  }
  parts.push({ key: 'inactive', label: i18n.t('policies:overview.model.bar.off'), tone: 'error', status: 'off', value: counts.inactive, filterStatus: 'inactive' })
  return parts
}

export type EndingPolicyRow = {
  id: string
  name: string
  dateKey: string
  daysLeft: number
  soon: boolean
}

/** Active, scheduled, draft, or pending policies ending inside the next `days` days, earliest first. */
export function buildEndingPolicies(
  policies: readonly PolicySummary[],
  todayKey: string,
  days = 90,
): EndingPolicyRow[] {
  const lastKey = addDaysToKey(todayKey, days)
  const rows: EndingPolicyRow[] = []
  for (const policy of policies) {
    if (policy.lifecycle === 'inactive' || policy.lifecycle === 'rejected') continue
    const endKey = policy.effectiveUntil
    if (!endKey || endKey < todayKey || endKey > lastKey) continue
    const daysLeft = Math.max(0, daysBetweenKeys(todayKey, endKey))
    rows.push({
      id: policy.id,
      name: policy.name,
      dateKey: endKey,
      daysLeft,
      soon: daysLeft < 8,
    })
  }
  return rows.sort((a, b) => a.daysLeft - b.daysLeft || compareNames(a.name, b.name))
}

export type EndingMonthTick = { label: string; percent: number }

/**
 * First-of-month ticks inside the next `days` days from `todayKey` (`YYYY-MM-DD`).
 * Skips ticks too close to "Today" (< 14%) or the right edge (> 96%) so labels never collide.
 */
export function buildEndingMonthTicks(todayKey: string, days = 90): EndingMonthTick[] {
  const [year, month] = todayKey.split('-').map(Number)
  const ticks: EndingMonthTick[] = []
  for (let offset = 1; offset <= 4; offset += 1) {
    const firstOfMonth = new Date(year, month - 1 + offset, 1)
    const firstKey = localDateKey(firstOfMonth)
    const daysAway = daysBetweenKeys(todayKey, firstKey)
    if (daysAway <= 0 || daysAway > days) continue
    const percent = (daysAway / days) * 100
    if (percent < 14 || percent > 96) continue
    ticks.push({ label: formatMonthShort(firstOfMonth), percent })
  }
  return ticks
}

/** Plain wording for every real `policy_approval_events` action from the backend. */
export function policyChangeVerb(action: string, language?: string): string {
  const tr = text(language)
  switch (action) {
    case 'submitted': return tr('policies:overview.model.verb.submitted')
    case 'approved': return tr('policies:overview.model.verb.approved')
    case 'rejected': return tr('policies:overview.model.verb.rejected')
    case 'reopened': return tr('policies:overview.model.verb.reopened')
    case 'deactivated': return tr('policies:overview.model.verb.deactivated')
    case 'reactivated': return tr('policies:overview.model.verb.reactivated')
    case 'published': return tr('policies:overview.model.verb.published')
    case 'returned_to_draft': return tr('policies:overview.model.verb.returnedToDraft')
    case 'labels_changed': return tr('policies:overview.model.verb.labelsChanged')
    default: return action.replaceAll('_', ' ')
  }
}

export type ImportantSentencePart = { text: string; strong?: boolean }

export type ImportantChangeLike = {
  action: string
  target_label: string
  details?: Record<string, unknown> | null
}

function readDetail(details: Record<string, unknown> | null | undefined, key: string): unknown {
  if (!details) return undefined
  const after = details.after
  if (after && typeof after === 'object' && !Array.isArray(after) && key in after) {
    return (after as Record<string, unknown>)[key]
  }
  return details[key]
}

function rolePhrase(role: string): string | undefined {
  if (role === 'owner') return i18n.t('policies:overview.model.change.rolePhrase.owner')
  if (role === 'security_admin') return i18n.t('policies:overview.model.change.rolePhrase.securityAdmin')
  if (role === 'reviewer') return i18n.t('policies:overview.model.change.rolePhrase.reviewer')
  return undefined
}

/**
 * Short change headline for Overview's "Important changes" block (the audit log page keeps its
 * own full sentences). Covers all `IMPORTANT_AUDIT_ACTIONS` from `repositories/overview.py` and
 * never guesses missing details.
 */
export function describeImportantChange(item: ImportantChangeLike, language?: string): ImportantSentencePart[] {
  const tr = text(language)
  const target = item.target_label.trim()
  const bold = (text: string): ImportantSentencePart => ({ text, strong: true })
  const plain = (text: string): ImportantSentencePart => ({ text })
  const enabled = readDetail(item.details, 'enabled')
  const roleValue = readDetail(item.details, 'role')

  switch (item.action) {
    case 'github.connected':
      return target
        ? [plain(`${tr('policies:overview.model.change.githubConnectedPrefix')} `), bold(target), plain(` ${tr('policies:overview.model.change.githubConnected')}`)]
        : [plain(tr('policies:overview.model.change.githubConnectedWhole'))]
    case 'github.disconnected':
      return target
        ? [plain(`${tr('policies:overview.model.change.githubDisconnectedPrefix')} `), bold(target), plain(` ${tr('policies:overview.model.change.githubDisconnected')}`)]
        : [plain(tr('policies:overview.model.change.githubDisconnectedWhole'))]
    case 'github.repository_linked':
      return target ? [bold(target), plain(` ${tr('policies:overview.model.change.linked')}`)] : [plain(tr('policies:overview.model.change.repositoryLinkedWhole'))]
    case 'github.repository_unlinked':
      return target ? [bold(target), plain(` ${tr('policies:overview.model.change.unlinked')}`)] : [plain(tr('policies:overview.model.change.repositoryUnlinkedWhole'))]
    case 'github.suspended':
      return target
        ? [plain(`${tr('policies:overview.model.change.githubAccessTo')} `), bold(target), plain(` ${tr('policies:overview.model.change.suspended')}`)]
        : [plain(tr('policies:overview.model.change.githubAccessSuspendedWhole'))]
    case 'github.unsuspended':
      return target
        ? [plain(`${tr('policies:overview.model.change.githubAccessTo')} `), bold(target), plain(` ${tr('policies:overview.model.change.restored')}`)]
        : [plain(tr('policies:overview.model.change.githubAccessRestoredWhole'))]
    case 'repository.history_deleted':
      return target ? [plain(`${tr('policies:overview.model.change.scanHistoryDeletedFor')} `), bold(target)] : [plain(tr('policies:overview.model.change.scanHistoryDeletedWhole'))]
    case 'scanner.trust_changed':
      if (typeof enabled === 'boolean') {
        return target
          ? [plain(`${tr(enabled ? 'policies:overview.model.change.trustForOn' : 'policies:overview.model.change.trustForOff')} `), bold(target)]
          : [plain(tr(enabled ? 'policies:overview.model.change.trustTurnedOn' : 'policies:overview.model.change.trustTurnedOff'))]
      }
      return target ? [plain(`${tr('policies:overview.model.change.trustChangedFor')} `), bold(target)] : [plain(tr('policies:overview.model.change.trustChanged'))]
    case 'scanner.settings_changed':
      return target ? [plain(`${tr('policies:overview.model.change.scannerSettingsFor')} `), bold(target)] : [plain(tr('policies:overview.model.change.scannerSettingsChanged'))]
    case 'api_key.created':
      return target
        ? [plain(`${tr('policies:overview.model.change.apiKeyPrefix')} `), bold(target), plain(` ${tr('policies:overview.model.change.createdSuffix')}`)]
        : [plain(tr('policies:overview.model.change.apiKeyCreatedWhole'))]
    case 'api_key.revoked':
      return target
        ? [plain(`${tr('policies:overview.model.change.apiKeyDeletedPrefix')} `), bold(target), plain(` ${tr('policies:overview.model.change.deletedSuffix')}`)]
        : [plain(tr('policies:overview.model.change.apiKeyDeletedWhole'))]
    case 'member.role_changed': {
      const phrase = typeof roleValue === 'string' ? rolePhrase(roleValue) : undefined
      if (phrase) {
        return target
          ? [bold(target), plain(` ${tr('policies:overview.model.change.isNow')} ${phrase}`)]
          : [plain(`${tr('policies:overview.model.change.roleChangedTo')} ${phrase}`)]
      }
      return target ? [bold(target), plain(` ${tr('policies:overview.model.change.roleChangedSuffix')}`)] : [plain(tr('policies:overview.model.change.memberRoleChangedWhole'))]
    }
    case 'member.removed':
      return target ? [bold(target), plain(` ${tr('policies:overview.model.change.removedSuffix')}`)] : [plain(tr('policies:overview.model.change.memberRemovedWhole'))]
    case 'member.disabled':
      return target ? [bold(target), plain(` ${tr('policies:overview.model.change.turnedOffSuffix')}`)] : [plain(tr('policies:overview.model.change.memberTurnedOffWhole'))]
    case 'member.enabled':
      return target ? [bold(target), plain(` ${tr('policies:overview.model.change.turnedOnSuffix')}`)] : [plain(tr('policies:overview.model.change.memberTurnedOnWhole'))]
    case 'member.ownership_transferred':
      return target ? [plain(`${tr('policies:overview.model.change.ownershipMovedTo')} `), bold(target)] : [plain(tr('policies:overview.model.change.ownershipMovedWhole'))]
    case 'workspace.review_setting_changed':
      return typeof enabled === 'boolean'
        ? [plain(tr(enabled ? 'policies:overview.model.change.approvalTurnedOn' : 'policies:overview.model.change.approvalTurnedOff'))]
        : [plain(tr('policies:overview.model.change.approvalChanged'))]
    case 'workspace.self_approval_changed':
      return typeof enabled === 'boolean'
        ? [plain(tr(enabled ? 'policies:overview.model.change.ownPrAllowed' : 'policies:overview.model.change.ownPrStopped'))]
        : [plain(tr('policies:overview.model.change.ownPrChanged'))]
    default:
      return target ? [bold(target), plain(` ${tr('policies:overview.model.change.changedSuffix')}`)] : [plain(tr('policies:overview.model.change.workspaceChangedWhole'))]
  }
}
