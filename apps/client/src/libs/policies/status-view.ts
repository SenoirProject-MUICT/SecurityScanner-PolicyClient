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

const noControl: PolicyStatusControl = { kind: 'none' }

/** Parses `YYYY-MM-DD` as a local date, so the label never slips a day across time zones. */
function parseDay(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(value)
}

export function formatDay(value: string) {
  const date = parseDay(value)
  return Number.isNaN(date.getTime()) ? 'recently' : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
}

export function formatAppliesWhen(policy: Pick<Policy, 'effectiveFrom' | 'effectiveUntil'>) {
  const { effectiveFrom: from, effectiveUntil: until } = policy
  if (from && until) return `${formatDay(from)} – ${formatDay(until)}`
  if (from) return `From ${formatDay(from)}`
  if (until) return `Until ${formatDay(until)}`
  return 'From publishing, no end date'
}

/**
 * The one sentence-and-control summary of a policy's lifecycle (design spec section 5).
 * Pure, so the whole table can be tested without rendering.
 */
export function getPolicyStatusView(policy: Policy, events: PolicyApprovalEvent[], access: PolicyStatusAccess, reviewEnabled: boolean | undefined, reviewState: ReviewState = 'ready', now = new Date()): PolicyStatusView {
  if (reviewState === 'loading') return { state: 'review-loading', title: '', description: '', note: null, control: { kind: 'loading' }, needsAnotherAdmin: false }
  if (reviewState === 'error') return { state: 'review-error', title: 'Approval status is unavailable', description: 'We couldn’t load this workspace’s review setting, so status actions are paused.', note: null, control: { kind: 'retry' }, needsAnotherAdmin: false }

  const lifecycle = getPolicyLifecycle(policy, now)
  const version = policy.version
  const submitted = events.find((event) => event.action === 'submitted' && event.policyVersion === version)
  const settled = events.find((event) => (policy.status === 'rejected' ? event.action === 'rejected' : event.action === 'approved' || event.action === 'published') && event.policyVersion === version)
  const onOffEvent = events.find((event) => event.action === (policy.status === 'inactive' ? 'deactivated' : 'reactivated'))
  const who = (event: PolicyApprovalEvent | undefined, fallback: string) => (event?.actorId && event.actorId === access.currentUserId ? 'You' : event?.actorName || fallback)
  const on = (event: PolicyApprovalEvent | undefined) => (event ? ` on ${formatDay(event.occurredAt)}` : '')
  const adminOnlyToggle = access.canReview ? '' : ' Only a security admin or the owner can turn a policy on or off.'

  switch (lifecycle) {
    case 'active': {
      const until = policy.effectiveUntil ? ` It applies until ${formatDay(policy.effectiveUntil)}.` : ' It applies until someone turns it off.'
      const control: PolicyStatusControl = access.canReview ? { kind: 'switch', checked: true } : noControl
      if (settled?.action === 'published') return { state: 'active-published', title: 'Applies to AI checks', description: `${who(settled, 'Someone')} published version ${version}${on(settled)}, while policy review was off.${adminOnlyToggle}`, note: null, control, needsAnotherAdmin: false }
      const lead = settled ? `${who(settled, 'Someone')} approved version ${version}${on(settled)}.` : `Version ${version} is approved.`
      return { state: 'active', title: 'Applies to AI checks', description: `${lead}${until}${adminOnlyToggle}`, note: null, control, needsAnotherAdmin: false }
    }
    case 'scheduled': {
      const from = formatDay(policy.effectiveFrom as string)
      const span = policy.effectiveUntil ? `It applies from ${from} to ${formatDay(policy.effectiveUntil)}.` : `It applies from ${from}, with no end date.`
      return { state: 'scheduled', title: `Scheduled to start on ${from}`, description: `${span}${access.canReview ? ' Turn it off to stop it starting.' : ''}`, note: null, control: access.canReview ? { kind: 'switch', checked: true } : noControl, needsAnotherAdmin: false }
    }
    case 'inactive': {
      if (policy.status === 'active') {
        const until = formatDay(policy.effectiveUntil as string)
        const review = reviewEnabled ? ' With review on, the new dates need approval.' : ''
        return { state: 'ended', title: `Ended on ${until}`, description: `After its end date it shows as Inactive.${access.canEdit ? ` Edit the dates to use it again.${review}` : ''}`, note: null, control: access.canEdit ? { kind: 'edit-dates' } : noControl, needsAnotherAdmin: false }
      }
      return { state: 'turned-off', title: 'Turned off', description: `${onOffEvent ? `${who(onOffEvent, 'Someone')} turned it off${on(onOffEvent)}. ` : ''}It doesn’t apply to AI checks.${adminOnlyToggle}`, note: null, control: access.canReview ? { kind: 'switch', checked: false } : noControl, needsAnotherAdmin: false }
    }
    case 'draft': {
      if (reviewEnabled === false) return { state: 'draft-publish', title: 'Draft: not published', description: access.canReview ? 'Publish it when it’s ready. It applies to AI checks as soon as it’s published.' : 'A security admin or the owner publishes it when it’s ready.', note: null, control: access.canReview ? { kind: 'publish' } : noControl, needsAnotherAdmin: false }
      return { state: 'draft-submit', title: 'Draft: not submitted', description: access.canReview ? 'It applies to AI checks only after a security admin or the owner approves it.' : 'A security admin or the owner submits it when it’s ready. It applies to AI checks only after approval.', note: null, control: access.canReview ? { kind: 'submit', label: 'Submit for approval' } : noControl, needsAnotherAdmin: false }
    }
    case 'rejected': {
      const note = settled?.note ? { author: who(settled, 'A reviewer'), text: settled.note, kind: 'reject' as const } : null
      return { state: 'rejected', title: 'Changes requested', description: `${settled ? `${who(settled, 'A reviewer')} rejected version ${version}${on(settled)}.` : `Version ${version} was rejected.`}`, note, control: access.canReview ? { kind: 'submit', label: 'Resubmit…' } : noControl, needsAnotherAdmin: false }
    }
    case 'pending': {
      const isOwn = Boolean(policy.submittedBy && policy.submittedBy === access.currentUserId)
      const submitter = isOwn ? 'You' : submitted?.actorName || 'Someone'
      const date = submitted ? on(submitted) : policy.submittedAt ? ` on ${formatDay(policy.submittedAt)}` : ''
      const note = submitted?.note ? { author: who(submitted, 'The author'), text: submitted.note, kind: 'submit' as const } : null
      if (!access.canReview) return { state: 'pending-viewer', title: 'Waiting for approval', description: `${submitter} submitted version ${version}${date}. A security admin or the owner will review it.`, note, control: noControl, needsAnotherAdmin: false }
      if (isOwn && access.activeWriterCount > 1) return { state: 'pending-own', title: 'Waiting for another admin', description: `You submitted version ${version}${date}. Another security admin or the owner needs to approve it.`, note, control: { kind: 'decide', canApprove: false }, needsAnotherAdmin: true }
      if (isOwn) return { state: 'pending-only-admin', title: 'Waiting for approval', description: 'You’re the only one who manages policies here, so you can approve your own submission. History will mark it as self-approved.', note, control: { kind: 'decide', canApprove: true }, needsAnotherAdmin: false }
      return { state: 'pending', title: 'Waiting for your approval', description: `${submitter} submitted version ${version}${date}.`, note, control: { kind: 'decide', canApprove: true }, needsAnotherAdmin: false }
    }
  }
}

export function formatDateTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Recently' : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date)
}

export function formatRelative(value: string, now = new Date()) {
  const then = new Date(value)
  if (Number.isNaN(then.getTime())) return 'recently'
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(then)
}

