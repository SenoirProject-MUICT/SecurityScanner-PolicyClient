import type { StatusKind } from '../../components/status-label.tsx'
import { compareNames, formatCount } from '../../libs/format/index.ts'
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
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`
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

export function formatAgeDays(days: number | null | undefined): string {
  if (days === null || days === undefined) return ''
  if (days <= 0) return 'today'
  return days === 1 ? '1 day' : `${days} days`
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

const SCANNER_REASON_SHORT: Record<string, string> = {
  intent_key_missing: 'TypeSafe key missing',
  record_upload_missing: 'results missing',
  record_unreadable: 'results unreadable',
  job_file_invalid: 'job.yml invalid',
  scanner_action_unavailable: 'action unavailable',
  action_not_pinned: 'action not pinned',
  shallow_checkout: 'shallow checkout',
  app_access_lost: 'GitHub access lost',
  workflow_missing: 'workflow missing',
  workflow_only_on_branch: 'workflow not on default branch',
  base_changed: 'base branch changed',
  last_run_errored: 'last scan failed',
  skill_outside_scan_paths: 'skills outside scan paths',
}

function normalizeSeverity(value: string | null | undefined): NeedRow['severity'] {
  if (!value) return null
  const lower = value.toLowerCase()
  if (lower === 'critical' || lower === 'high' || lower === 'medium' || lower === 'low') return lower
  return null
}

function moreSuffix(shown: number, total: number): string | null {
  const rest = total - shown
  return rest > 0 ? `${rest} more` : null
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

  if (needs.reviews && needs.reviews.count > 0) {
    const { count, oldest_days: oldestDays, sample } = needs.reviews
    const parts: string[] = []
    if (oldestDays !== null && oldestDays !== undefined) {
      const age = formatAgeDays(oldestDays)
      parts.push(count > 1 ? `Oldest ${age}` : age)
    }
    if (sample) {
      const prRef = sample.pr_number ? `${sample.repository_name} #${sample.pr_number}` : sample.repository_name
      parts.push(prRef)
    }
    rows.push({
      key: 'reviews',
      tone: 'warn',
      title: `${formatCount(count)} security ${count === 1 ? 'review' : 'reviews'}`,
      detailParts: parts,
      severity: normalizeSeverity(sample?.suggested_severity),
      actionLabel: 'Review',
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
        typeSafeDetailSuffix = isReviewer ? 'an admin can fix it' : undefined
      } else {
        const reason = first.problem_code ? SCANNER_REASON_SHORT[first.problem_code] : undefined
        parts.push(reason ? `${first.repository_name} · ${reason}` : first.repository_name)
        if (isReviewer) parts.push('an admin can fix it')
      }
      const rest = moreSuffix(1, count)
      if (rest) parts.push(rest)
    }

    rows.push({
      key: 'scanner',
      tone: 'warn',
      title: `${formatCount(count)} ${count === 1 ? 'scanner needs' : 'scanners need'} attention`,
      detailParts: parts,
      hasTypeSafeKeyMissing,
      typeSafeDetailPrefix,
      typeSafeDetailSuffix,
      actionLabel: isReviewer ? 'Open' : 'Fix',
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
      title: `${formatCount(count)} ${count === 1 ? 'pull request' : 'pull requests'} blocked`,
      detailParts: parts,
      actionLabel: 'Open',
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
      title: `${formatCount(count)} scan ${count === 1 ? 'error' : 'errors'}`,
      detailParts: parts,
      actionLabel: first && canActOnPullRequests(role) ? 'Scan again' : 'Open',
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
      parts.push(count > 1 ? `Oldest ${age}` : age)
    }
    if (items[0]) parts.push(items[0].name)
    const rest = moreSuffix(items[0] ? 1 : 0, count)
    if (rest && count > 2) parts.push(rest)
    const single = count === 1 && items[0]
    rows.push({
      key: 'approve',
      tone: 'warn',
      title: `${formatCount(count)} ${count === 1 ? 'policy' : 'policies'} to approve`,
      detailParts: parts,
      actionLabel: 'Open',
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
      title: `${formatCount(count)} ${count === 1 ? 'policy ends' : 'policies end'} this week`,
      detailParts: parts,
      actionLabel: 'Open',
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
      title: `${formatCount(count)} ${count === 1 ? 'draft' : 'drafts'} not submitted`,
      detailParts: parts,
      actionLabel: 'Open',
      href: single ? `${base}/policies/${encodeURIComponent(single.id)}` : `${base}/policies?status=draft`,
    })
  }

  if (needs.invites && needs.invites.count > 0) {
    const { count, items } = needs.invites
    const parts = items.slice(0, 2).map((item) => {
      const label = item.email ?? 'Invitation'
      return `${label}, ${formatAgeDays(item.age_days)}`
    })
    const rest = moreSuffix(Math.min(2, items.length), count)
    if (rest) parts.push(rest)
    rows.push({
      key: 'invites',
      tone: 'mut',
      title: `${formatCount(count)} ${count === 1 ? 'person' : 'people'} not joined`,
      detailParts: parts,
      actionLabel: 'Open',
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
    { key: 'active', label: 'Active', tone: 'allow', status: 'on', value: counts.active, filterStatus: 'active' },
    { key: 'scheduled', label: 'Starts later', tone: 'later', status: 'later', value: counts.scheduled, filterStatus: 'scheduled' },
  ]
  if (reviewEnabled) {
    parts.push({ key: 'pending', label: 'Waiting for approval', tone: 'review', status: 'wait', value: counts.pending, filterStatus: 'pending' })
  }
  parts.push({ key: 'draft', label: 'Draft', tone: 'draft', status: 'draft', value: counts.draft, filterStatus: 'draft' })
  if (reviewEnabled && counts.rejected > 0) {
    parts.push({ key: 'rejected', label: 'Sent back', tone: 'block', status: 'attn', value: counts.rejected, filterStatus: 'rejected' })
  }
  parts.push({ key: 'inactive', label: 'Off', tone: 'error', status: 'off', value: counts.inactive, filterStatus: 'inactive' })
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
    ticks.push({ label: MONTHS[firstOfMonth.getMonth()], percent })
  }
  return ticks
}

/** Plain wording for every real `policy_approval_events` action from the backend. */
export function policyChangeVerb(action: string): string {
  switch (action) {
    case 'submitted': return 'sent for approval'
    case 'approved': return 'approved'
    case 'rejected': return 'sent back'
    case 'reopened': return 'edited'
    case 'deactivated': return 'turned off'
    case 'reactivated': return 'turned on'
    case 'published': return 'published'
    case 'returned_to_draft': return 'moved back to draft'
    case 'labels_changed': return 'labels changed'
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

const ROLE_PHRASES: Record<string, string> = {
  owner: 'the owner',
  security_admin: 'a security admin',
  reviewer: 'a reviewer',
}

/**
 * Short change headline for Overview's "Important changes" block (the audit log page keeps its
 * own full sentences). Covers all `IMPORTANT_AUDIT_ACTIONS` from `repositories/overview.py` and
 * never guesses missing details.
 */
export function describeImportantChange(item: ImportantChangeLike): ImportantSentencePart[] {
  const target = item.target_label.trim()
  const bold = (text: string): ImportantSentencePart => ({ text, strong: true })
  const plain = (text: string): ImportantSentencePart => ({ text })
  const enabled = readDetail(item.details, 'enabled')
  const roleValue = readDetail(item.details, 'role')

  switch (item.action) {
    case 'github.connected':
      return target ? [plain('GitHub '), bold(target), plain(' connected')] : [plain('GitHub connected')]
    case 'github.disconnected':
      return target ? [plain('GitHub '), bold(target), plain(' disconnected')] : [plain('GitHub disconnected')]
    case 'github.repository_linked':
      return target ? [bold(target), plain(' linked')] : [plain('Repository linked')]
    case 'github.repository_unlinked':
      return target ? [bold(target), plain(' unlinked')] : [plain('Repository unlinked')]
    case 'github.suspended':
      return target ? [plain('GitHub access to '), bold(target), plain(' suspended')] : [plain('GitHub access suspended')]
    case 'github.unsuspended':
      return target ? [plain('GitHub access to '), bold(target), plain(' restored')] : [plain('GitHub access restored')]
    case 'repository.history_deleted':
      return target ? [plain('Scan history deleted for '), bold(target)] : [plain('Scan history deleted')]
    case 'scanner.trust_changed':
      if (typeof enabled === 'boolean') {
        return target
          ? [plain(`Trust checks ${enabled ? 'on' : 'off'} for `), bold(target)]
          : [plain(`Trust checks turned ${enabled ? 'on' : 'off'}`)]
      }
      return target ? [plain('Trust checks changed for '), bold(target)] : [plain('Trust checks changed')]
    case 'scanner.settings_changed':
      return target ? [plain('Scanner settings changed for '), bold(target)] : [plain('Scanner settings changed')]
    case 'api_key.created':
      return target ? [plain('API key '), bold(target), plain(' created')] : [plain('API key created')]
    case 'api_key.revoked':
      return target ? [plain('API key '), bold(target), plain(' deleted')] : [plain('API key deleted')]
    case 'member.role_changed': {
      const phrase = typeof roleValue === 'string' ? ROLE_PHRASES[roleValue] : undefined
      if (phrase) {
        return target ? [bold(target), plain(` is now ${phrase}`)] : [plain(`Role changed to ${phrase}`)]
      }
      return target ? [bold(target), plain(' role changed')] : [plain('Member role changed')]
    }
    case 'member.removed':
      return target ? [bold(target), plain(' removed')] : [plain('Member removed')]
    case 'member.disabled':
      return target ? [bold(target), plain(' turned off')] : [plain('Member turned off')]
    case 'member.enabled':
      return target ? [bold(target), plain(' turned on')] : [plain('Member turned on')]
    case 'member.ownership_transferred':
      return target ? [plain('Ownership moved to '), bold(target)] : [plain('Ownership moved')]
    case 'workspace.review_setting_changed':
      return typeof enabled === 'boolean'
        ? [plain(`Policy approval turned ${enabled ? 'on' : 'off'}`)]
        : [plain('Policy approval changed')]
    case 'workspace.self_approval_changed':
      return typeof enabled === 'boolean'
        ? [plain(`Own-PR decisions ${enabled ? 'allowed' : 'stopped'}`)]
        : [plain('Own-PR decisions changed')]
    default:
      return target ? [bold(target), plain(' changed')] : [plain('Workspace changed')]
  }
}
