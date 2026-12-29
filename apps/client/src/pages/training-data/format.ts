import { ApiError } from '@/libs/api/client'
import i18n from '@/libs/i18n'
import { formatCount } from '@/libs/format'
import type { DownloadFormat, TrainingFilters } from '@/libs/training-data/api'

const tr = (key: string, opts?: Record<string, unknown>) =>
  (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`settings:trainingData.${key}`, { ...(opts ?? {}), lng: i18n.language })
const exists = (key: string) => i18n.exists(`settings:trainingData.${key}`, { lng: i18n.language })

export const severities = ['critical', 'high', 'medium', 'low', 'info'] as const
const decisions = ['safe', 'risky'] as const
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export const disagreementLabels = new Proxy({} as Record<string, string>, {
  get: (_target, property) => typeof property === 'string' ? tr(`disagreement.${property}`) : undefined,
  ownKeys: () => ['scanner-too-cautious', 'scanner-missed', 'severity-differs'],
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
})

export const formats: { id: DownloadFormat; name: string; description: string }[] = [
  { id: 'messages', get name() { return tr('formats.messages.name') }, get description() { return tr('formats.messages.description') } },
  { id: 'sharegpt', get name() { return tr('formats.sharegpt.name') }, get description() { return tr('formats.sharegpt.description') } },
  { id: 'alpaca', get name() { return tr('formats.alpaca.name') }, get description() { return tr('formats.alpaca.description') } },
  { id: 'csv', get name() { return tr('formats.csv.name') }, get description() { return tr('formats.csv.description') } },
  { id: 'full', get name() { return tr('formats.full.name') }, get description() { return tr('formats.full.description') } },
]

export function severityLabel(value: string) {
  const key = `severity.${value.toLowerCase()}`
  return exists(key) ? tr(key) : humanize(value)
}

export function decisionLabel(value: string) {
  const key = `decision.${value.toLowerCase()}`
  return exists(key) ? tr(key) : humanize(value)
}

export function statusLabel(value: string) {
  const key = value === 'started' ? 'downloads.statusStarted' : value === 'completed' ? 'downloads.statusCompleted' : value === 'failed' ? 'downloads.statusFailed' : ''
  return key ? tr(key) : humanize(value)
}

export function humanize(value: string) {
  const words = value.replace(/[_-]+/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function verdictLabel(value: string | null | undefined) {
  switch (value) {
    case 'allow': return tr('verdict.allow')
    case 'review':
    case 'needs_review': return tr('verdict.review')
    case 'block': return tr('verdict.block')
    case 'error': return tr('verdict.error')
    case 'nothing_to_scan': return tr('verdict.nothing')
    default: return value ? humanize(value) : tr('verdict.none')
  }
}

export function incompleteLabel(reason: string | null) {
  switch (reason) {
    case 'pending': return tr('incompleteReason.pending')
    case 'mismatch': return tr('incompleteReason.mismatch')
    case 'missing': return tr('incompleteReason.missing')
    case 'too_large': return tr('incompleteReason.tooLarge')
    case 'not_text': return tr('incompleteReason.notText')
    case 'skipped_limit': return tr('incompleteReason.skippedLimit')
    case 'purged': return tr('incompleteReason.purged')
    case 'no_files': return tr('incompleteReason.noFiles')
    case 'unavailable': return tr('incompleteReason.unavailable')
    default: return reason ? humanize(reason) : ''
  }
}

export function count(value: number, label: string) {
  const base = label.replace(/[^a-z]+(.)?/gi, (_, letter?: string) => letter ? letter.toUpperCase() : '')
  return tr(`count.${base}${value === 1 ? 'One' : 'Many'}`, { count: formatCount(value) })
}

export function readFilters(params: URLSearchParams): TrainingFilters {
  const decision = decisions.find((item) => item === params.get('decision'))
  const severity = severities.find((item) => item === params.get('severity'))
  const risk = params.get('risk_type') ?? ''
  const repo = params.get('repository_id') ?? ''
  const reviewer = params.get('reviewer_id') ?? ''
  const from = params.get('from_date') ?? ''
  const to = params.get('to_date') ?? ''
  const filters: TrainingFilters = {}
  if (decision) filters.decision = decision
  if (severity) filters.severity = severity
  if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(risk) && risk.length <= 64) filters.risk_type = risk
  if (params.get('disagreements_only') === 'true') filters.disagreements_only = true
  if (uuid.test(repo)) filters.repository_id = repo
  if (uuid.test(reviewer)) filters.reviewer_id = reviewer
  if (validDay(from)) filters.from_date = from
  if (validDay(to) && (!filters.from_date || from <= to)) filters.to_date = to
  return filters
}

function validDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function filterParams(filters: TrainingFilters) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, String(value))
  }
  return params
}

export type FilterNames = { risk: Map<string, string>; repository: Map<string, string>; reviewer: Map<string, string> }

export function filterLabels(filters: TrainingFilters, names: FilterNames): [keyof TrainingFilters, string][] {
  const labels: [keyof TrainingFilters, string][] = []
  if (filters.decision) labels.push(['decision', tr('filter.decision', { value: decisionLabel(filters.decision) })])
  if (filters.risk_type) labels.push(['risk_type', names.risk.get(filters.risk_type) ?? humanize(filters.risk_type)])
  if (filters.severity) labels.push(['severity', tr('filter.severity', { value: severityLabel(filters.severity) })])
  if (filters.disagreements_only) labels.push(['disagreements_only', tr('filter.disagreementsOnly')])
  if (filters.repository_id) labels.push(['repository_id', names.repository.get(filters.repository_id) ?? tr('filter.repository', { id: filters.repository_id })])
  if (filters.reviewer_id) labels.push(['reviewer_id', names.reviewer.get(filters.reviewer_id) ?? tr('filter.reviewer', { id: filters.reviewer_id })])
  if (filters.from_date) labels.push(['from_date', tr('filter.from', { date: filters.from_date })])
  if (filters.to_date) labels.push(['to_date', tr('filter.through', { date: filters.to_date })])
  return labels
}

export function downloadError(error: unknown) {
  if (error instanceof ApiError && error.status === 413) return tr('downloadError.tooLarge')
  if (error instanceof ApiError && error.status === 429) {
    return error.retryAfterSeconds
      ? tr('downloadError.rateTry', { wait: count(error.retryAfterSeconds, 'second') })
      : tr('downloadError.rateWait')
  }
  return tr('downloadError.failed')
}
