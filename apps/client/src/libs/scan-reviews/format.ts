import i18n from '../i18n/index.ts'
import type { RiskType, ReviewSeverity, ScanFinding, ScanReview, ScanReviewEvent } from './types'

const tr = (key: string, opts?: Record<string, unknown>) =>
  (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`reviews:securityReviews.${key}`, { ...(opts ?? {}), lng: i18n.language })

export const SEVERITIES: ReviewSeverity[] = ['info', 'low', 'medium', 'high', 'critical']
export const severityLabel: Record<ReviewSeverity, string> = new Proxy({} as Record<ReviewSeverity, string>, {
  get: (_target, property) => typeof property === 'string' ? tr(`severity.${property}`) : undefined,
  ownKeys: () => ['info', 'low', 'medium', 'high', 'critical'],
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
})
const rank = (severity: string) => SEVERITIES.indexOf(severity as ReviewSeverity)

export function isReviewSeverity(value: string): value is ReviewSeverity { return rank(value) >= 0 }

/** The highest severity among findings, used to fill the form in; null when there are none. */
export function highestSeverity(findings: ScanFinding[]): ReviewSeverity | null {
  return findings.map((finding) => finding.severity).filter(isReviewSeverity).sort((a, b) => rank(b) - rank(a))[0] ?? null
}

export type ReviewTab = 'mine' | 'open' | 'done'
export const REVIEW_TAB_VALUES: ReviewTab[] = ['mine', 'open', 'done']
export function reviewTabLabel(value: ReviewTab) { return tr(`tabs.${value}`) }
export function reviewTabs() {
  return REVIEW_TAB_VALUES.map((value) => ({ value, label: reviewTabLabel(value) }))
}

export function isDone(review: ScanReview) { return Boolean(review.decided_at) }
export function isEdited(review: ScanReview) { return review.revision > 1 }

/** Risk-type names for a review's keys, in the order picked, keeping removed types readable. */
export function riskTypeNames(keys: string[], types: RiskType[]) {
  return keys.map((key) => types.find((type) => type.key === key)?.name ?? key)
}

/** "Hidden instructions, Data exfiltration +2": the first two names and a count. */
export function summariseNames(names: string[], shown = 2) {
  if (names.length <= shown) return names.join(', ')
  return `${names.slice(0, shown).join(', ')} +${names.length - shown}`
}

/** One plain sentence for each history entry. */
export function eventText(event: ScanReviewEvent, name: (id: string | null) => string) {
  const actor = name(event.actor_id)
  const own = event.details.self_approval ? tr('events.ownApproval') : ''
  const decision = typeof event.details.decision === 'string' ? decisionWord(event.details.decision) : null
  switch (event.kind) {
    case 'assigned':
      return event.details.reason === 'fewest_open'
        ? tr('events.assignedAuto')
        : tr('events.assigned', { name: name(typeof event.details.to === 'string' ? event.details.to : null) })
    case 'taken': return tr('events.taken', { actor })
    case 'reassigned': return tr('events.reassigned', { actor, name: name(typeof event.details.to === 'string' ? event.details.to : null) })
    case 'carried_over': return tr('events.carriedOver')
    case 'superseded': return tr('events.superseded')
    case 'completed':
      return tr('events.completed', { actor, decision: decision ? tr('events.completedAs', { decision }) : '', own })
    case 'resent':
      return tr('events.resent', {
        decision: String(event.details.decision),
        name: name(typeof event.details.decided_by === 'string' ? event.details.decided_by : null),
      })
    case 'edited':
      return tr('events.edited', { actor, decision: decision ? tr('events.editedNow', { decision }) : '', own })
  }
}

/** The decision word as people read it; unknown values stay as they came from the server. */
export function decisionWord(decision: string) {
  return decision === 'safe' || decision === 'risky' ? tr(`decision.${decision}`) : decision
}

/** A path and its trailing lines of text without leaking long evidence into the layout. */
export function lineRange(finding: Pick<ScanFinding, 'line_start' | 'line_end'>) {
  return finding.line_end > finding.line_start
    ? tr('evidence.lines', { from: finding.line_start, to: finding.line_end })
    : tr('evidence.line', { line: finding.line_start })
}

export function groupByFile(findings: ScanFinding[]) {
  const groups = new Map<string, ScanFinding[]>()
  for (const finding of findings) groups.set(finding.path, [...(groups.get(finding.path) ?? []), finding])
  return [...groups].map(([path, items]) => ({ path, findings: items }))
}

function isInvisible(code: number) {
  return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f || (code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2060 && code <= 0x2064) || code === 0xfeff || (code >= 0xe0000 && code <= 0xe007f)
}

/** Makes invisible and control characters visible, as the design shows ("U+E0049"). */
export function showInvisible(text: string) {
  return Array.from(text, (char) => isInvisible(char.codePointAt(0)!) ? `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]` : char).join('')
}
