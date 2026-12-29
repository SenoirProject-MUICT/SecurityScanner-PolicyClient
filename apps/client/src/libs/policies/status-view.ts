import i18n from '../i18n/index.ts'
import { formatMonthDayYear, formatMonthDayYearTime, relativeTimeLong } from '../format/index.ts'
import { getPolicyLifecycle } from './status'
import type { Policy, PolicyApprovalEvent } from './types'

/** What the signed-in person may do with this policy. Reviewers hold none of these. */
export type PolicyStatusAccess = { canReview: boolean; canEdit: boolean; currentUserId: string; activeWriterCount: number }

export type PolicyStatusControl =
  | { kind: 'none' }
  | { kind: 'switch'; checked: boolean }
  | { kind: 'edit-dates' }
  | { kind: 'submit'; label: string }
  | { kind: 'publish' }
  | { kind: 'decide'; canApprove: boolean }
  | { kind: 'loading' }
  | { kind: 'retry' }

export type PolicyStatusView = {
  /** Stable name of the row in the lifecycle table, for tests and styling. */
  state: string
  title: string
  description: string
  note: { author: string; text: string; kind: 'submit' | 'reject' } | null
  control: PolicyStatusControl
  /** Set when the pending policy was submitted by the person looking at it. */
  needsAnotherAdmin: boolean
}

type ReviewState = 'loading' | 'ready' | 'error'

function text(language?: string) {
  const lng = language ?? i18n.language
  return (key: string, opts?: Record<string, unknown>) => (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(key, { ...(opts ?? {}), lng })
}

const noControl: PolicyStatusControl = { kind: 'none' }

/** Parses `YYYY-MM-DD` as a local date, so the label never slips a day across time zones. */
function parseDay(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(value)
}

export function formatDay(value: string, language?: string) {
  const date = parseDay(value)
  return Number.isNaN(date.getTime()) ? text(language)('policies:status.view.recently') : formatMonthDayYear(date)
}

export function formatAppliesWhen(policy: Pick<Policy, 'effectiveFrom' | 'effectiveUntil'>, language?: string) {
  const tr = text(language)
  const { effectiveFrom: from, effectiveUntil: until } = policy
  if (from && until) return tr('policies:status.view.appliesFromTo', { from: formatDay(from, language), until: formatDay(until, language) })
  if (from) return tr('policies:status.view.appliesFrom', { date: formatDay(from, language) })
  if (until) return tr('policies:status.view.appliesUntil', { date: formatDay(until, language) })
  return tr('policies:status.view.appliesAlways')
}

/**
 * The one sentence-and-control summary of a policy's lifecycle (design spec section 5).
 * Pure, so the whole table can be tested without rendering.
 */
export function getPolicyStatusView(policy: Policy, events: PolicyApprovalEvent[], access: PolicyStatusAccess, reviewEnabled: boolean | undefined, reviewState: ReviewState = 'ready', now = new Date(), language?: string): PolicyStatusView {
  const tr = text(language)
  if (reviewState === 'loading') return { state: 'review-loading', title: '', description: '', note: null, control: { kind: 'loading' }, needsAnotherAdmin: false }
  if (reviewState === 'error') return { state: 'review-error', title: tr('policies:status.view.reviewErrorTitle'), description: tr('policies:status.view.reviewErrorBody'), note: null, control: { kind: 'retry' }, needsAnotherAdmin: false }

  const lifecycle = getPolicyLifecycle(policy, now)
  const version = policy.version
  const you = tr('policies:status.view.you')
  const someone = tr('policies:status.view.someone')
  const aReviewer = tr('policies:status.view.aReviewer')
  const theAuthor = tr('policies:status.view.theAuthor')
  const submitted = events.find((event) => event.action === 'submitted' && event.policyVersion === version)
  const settled = events.find((event) => (policy.status === 'rejected' ? event.action === 'rejected' : event.action === 'approved' || event.action === 'published') && event.policyVersion === version)
  const onOffEvent = events.find((event) => event.action === (policy.status === 'inactive' ? 'deactivated' : 'reactivated'))
  const who = (event: PolicyApprovalEvent | undefined, fallback: string) => (event?.actorId && event.actorId === access.currentUserId ? you : event?.actorName || fallback)
  const onDate = (value: string) => ` ${tr('policies:status.view.onDate', { date: formatDay(value) })}`
  const on = (event: PolicyApprovalEvent | undefined) => (event ? onDate(event.occurredAt) : '')
  const adminOnlyToggle = access.canReview ? '' : ` ${tr('policies:status.view.adminOnlyToggle')}`

  switch (lifecycle) {
    case 'active': {
      const until = policy.effectiveUntil
        ? ` ${tr('policies:status.view.untilDate', { date: formatDay(policy.effectiveUntil) })}`
        : ` ${tr('policies:status.view.untilOff')}`
      const control: PolicyStatusControl = access.canReview ? { kind: 'switch', checked: true } : noControl
      if (settled?.action === 'published') return { state: 'active-published', title: tr('policies:status.view.appliesToAi'), description: tr('policies:status.view.publishedOff', { who: who(settled, someone), version, on: on(settled), admin: adminOnlyToggle }), note: null, control, needsAnotherAdmin: false }
      const lead = settled ? tr('policies:status.view.approvedVersion', { who: who(settled, someone), version, on: on(settled) }) : tr('policies:status.view.versionApproved', { version })
      return { state: 'active', title: tr('policies:status.view.appliesToAi'), description: `${lead}${until}${adminOnlyToggle}`, note: null, control, needsAnotherAdmin: false }
    }
    case 'scheduled': {
      const from = formatDay(policy.effectiveFrom as string)
      const span = policy.effectiveUntil
        ? tr('policies:status.view.scheduledSpan', { from, until: formatDay(policy.effectiveUntil) })
        : tr('policies:status.view.scheduledOpen', { from })
      const hint = access.canReview ? ` ${tr('policies:status.view.scheduledHint')}` : ''
      return { state: 'scheduled', title: tr('policies:status.view.scheduledTitle', { date: from }), description: `${span}${hint}`, note: null, control: access.canReview ? { kind: 'switch', checked: true } : noControl, needsAnotherAdmin: false }
    }
    case 'inactive': {
      if (policy.status === 'active') {
        const until = formatDay(policy.effectiveUntil as string)
        const review = reviewEnabled ? ` ${tr('policies:status.view.withReview')}` : ''
        return { state: 'ended', title: tr('policies:status.view.endedTitle', { date: until }), description: `${tr('policies:status.view.endedBody')}${access.canEdit ? ` ${tr('policies:status.view.editDatesHint')}${review}` : ''}`, note: null, control: access.canEdit ? { kind: 'edit-dates' } : noControl, needsAnotherAdmin: false }
      }
      const turnedOff = onOffEvent ? `${tr('policies:status.view.turnedOffBy', { who: who(onOffEvent, someone), on: on(onOffEvent) })} ` : ''
      return { state: 'turned-off', title: tr('policies:status.view.turnedOffTitle'), description: `${turnedOff}${tr('policies:status.view.notApplyAi')}${adminOnlyToggle}`, note: null, control: access.canReview ? { kind: 'switch', checked: false } : noControl, needsAnotherAdmin: false }
    }
    case 'draft': {
      if (reviewEnabled === false) return { state: 'draft-publish', title: tr('policies:status.view.draftNotPublished'), description: access.canReview ? tr('policies:status.view.draftPublishReady') : tr('policies:status.view.draftPublishOther'), note: null, control: access.canReview ? { kind: 'publish' } : noControl, needsAnotherAdmin: false }
      return { state: 'draft-submit', title: tr('policies:status.view.draftNotSubmitted'), description: access.canReview ? tr('policies:status.view.draftSubmitReady') : tr('policies:status.view.draftSubmitOther'), note: null, control: access.canReview ? { kind: 'submit', label: tr('policies:status.view.submitForApproval') } : noControl, needsAnotherAdmin: false }
    }
    case 'rejected': {
      const note = settled?.note ? { author: who(settled, aReviewer), text: settled.note, kind: 'reject' as const } : null
      const description = settled
        ? tr('policies:status.view.rejectedBy', { who: who(settled, aReviewer), version, on: on(settled) })
        : tr('policies:status.view.versionRejected', { version })
      return { state: 'rejected', title: tr('policies:status.view.changesRequested'), description, note, control: access.canReview ? { kind: 'submit', label: tr('policies:status.view.resubmit') } : noControl, needsAnotherAdmin: false }
    }
    case 'pending': {
      const isOwn = Boolean(policy.submittedBy && policy.submittedBy === access.currentUserId)
      const submitter = isOwn ? you : submitted?.actorName || someone
      const date = submitted ? on(submitted) : policy.submittedAt ? onDate(policy.submittedAt) : ''
      const note = submitted?.note ? { author: who(submitted, theAuthor), text: submitted.note, kind: 'submit' as const } : null
      if (!access.canReview) return { state: 'pending-viewer', title: tr('policies:status.view.waitingForApproval'), description: tr('policies:status.view.submittedReview', { submitter, version, date }), note, control: noControl, needsAnotherAdmin: false }
      if (isOwn && access.activeWriterCount > 1) return { state: 'pending-own', title: tr('policies:status.view.waitingAnotherAdmin'), description: tr('policies:status.view.submittedAnother', { version, date }), note, control: { kind: 'decide', canApprove: false }, needsAnotherAdmin: true }
      if (isOwn) return { state: 'pending-only-admin', title: tr('policies:status.view.waitingForApproval'), description: tr('policies:status.view.onlyAdmin'), note, control: { kind: 'decide', canApprove: true }, needsAnotherAdmin: false }
      return { state: 'pending', title: tr('policies:status.view.waitingForYourApproval'), description: tr('policies:status.view.submitted', { submitter, version, date }), note, control: { kind: 'decide', canApprove: true }, needsAnotherAdmin: false }
    }
  }
}

export function formatDateTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? i18n.t('policies:status.view.recentlyCap') : formatMonthDayYearTime(date)
}

export function formatRelative(value: string, now = new Date()) {
  return relativeTimeLong(value, now)
}

