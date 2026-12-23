import type { RiskType, ReviewSeverity, ScanFinding, ScanReview, ScanReviewEvent } from './types'

export const SEVERITIES: ReviewSeverity[] = ['info', 'low', 'medium', 'high', 'critical']
export const severityLabel: Record<ReviewSeverity, string> = { info: 'Info', low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' }
const rank = (severity: string) => SEVERITIES.indexOf(severity as ReviewSeverity)

export function isReviewSeverity(value: string): value is ReviewSeverity { return rank(value) >= 0 }

/** The highest severity among findings, used to fill the form in; null when there are none. */
export function highestSeverity(findings: ScanFinding[]): ReviewSeverity | null {
  return findings.map((finding) => finding.severity).filter(isReviewSeverity).sort((a, b) => rank(b) - rank(a))[0] ?? null
}

export type ReviewTab = 'mine' | 'open' | 'done'
export const reviewTabs: Array<{ value: ReviewTab; label: string }> = [
  { value: 'mine', label: 'Assigned to me' },
  { value: 'open', label: 'All open' },
  { value: 'done', label: 'Done' },
]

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
  const own = event.details.self_approval ? ' (they approved their own pull request)' : ''
  switch (event.kind) {
    case 'assigned': return event.details.reason === 'fewest_open' ? 'Assigned automatically to the reviewer with the fewest open reviews' : `Assigned to ${name(typeof event.details.to === 'string' ? event.details.to : null)}`
    case 'taken': return `${actor} took this review`
    case 'reassigned': return `${actor} reassigned it to ${name(typeof event.details.to === 'string' ? event.details.to : null)}`
    case 'carried_over': return 'Decision carried over from an earlier commit because the scanned content did not change'
    case 'superseded': return 'A newer commit changed the scanned content, so this review was replaced'
    case 'completed': return `${actor} saved the review${typeof event.details.decision === 'string' ? ` as ${event.details.decision}` : ''}${own}`
    case 'resent': return `Earlier decision (${String(event.details.decision)}, by ${name(typeof event.details.decided_by === 'string' ? event.details.decided_by : null)}) sent to GitHub automatically`
    case 'edited': return `${actor} edited the review${typeof event.details.decision === 'string' ? `, now ${event.details.decision}` : ''}${own}`
  }
}

/** A path and its trailing lines of text without leaking long evidence into the layout. */
export function lineRange(finding: Pick<ScanFinding, 'line_start' | 'line_end'>) {
  return finding.line_end > finding.line_start ? `Lines ${finding.line_start}–${finding.line_end}` : `Line ${finding.line_start}`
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
