import { ApiError } from '@/libs/api/client'
import type { DownloadFormat, TrainingFilters } from '@/libs/training-data/api'

export const severities = ['critical', 'high', 'medium', 'low', 'info'] as const
const decisions = ['safe', 'risky'] as const
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export const disagreementLabels = {
  'scanner-too-cautious': 'Scanner too cautious',
  'scanner-missed': 'Scanner missed',
  'severity-differs': 'Severity differs',
}

export const formats = [
  { id: 'messages', name: 'Chat messages (JSONL)', description: 'For Qwen, Llama, Mistral, Gemma, DeepSeek, OpenAI, Hugging Face TRL, Unsloth, LLaMA-Factory and ms-swift.' },
  { id: 'sharegpt', name: 'ShareGPT conversations (JSONL)', description: 'For tools that read a ShareGPT conversations list.' },
  { id: 'alpaca', name: 'Alpaca (JSONL)', description: 'For tools that expect instruction, input and output fields.' },
  { id: 'csv', name: 'Spreadsheet (CSV)', description: 'For Excel or Sheets. Review labels and metadata without file text.' },
  { id: 'full', name: 'Full records (JSONL)', description: 'For data pipelines that need file text, findings, history, versions and flags.' },
] satisfies { id: DownloadFormat; name: string; description: string }[]

export function humanize(value: string) {
  const words = value.replace(/[_-]+/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function verdictLabel(value: string | null | undefined) {
  switch (value) {
    case 'allow': return 'Allow'
    case 'review':
    case 'needs_review': return 'Needs review'
    case 'block': return 'Block'
    case 'error': return 'Scan error'
    case 'nothing_to_scan': return 'Nothing to scan'
    default: return value ? humanize(value) : 'No verdict'
  }
}

export function incompleteLabel(reason: string | null) {
  switch (reason) {
    case 'pending': return 'File capture is pending'
    case 'mismatch': return 'File changed after the scan'
    case 'missing': return 'File could not be found'
    case 'too_large': return 'File exceeds the capture size limit'
    case 'not_text': return 'File does not contain plain text'
    case 'skipped_limit': return 'Sample exceeds the file capture limit'
    case 'purged': return 'File text expired'
    case 'no_files': return 'No files captured'
    case 'unavailable': return 'File text is unavailable'
    default: return reason ? humanize(reason) : ''
  }
}

const countFormat = new Intl.NumberFormat()
export function count(value: number, label: string, plural = `${label}s`) {
  return `${countFormat.format(value)} ${value === 1 ? label : plural}`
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
  if (filters.decision) labels.push(['decision', `Decision is ${humanize(filters.decision)}`])
  if (filters.risk_type) labels.push(['risk_type', names.risk.get(filters.risk_type) ?? humanize(filters.risk_type)])
  if (filters.severity) labels.push(['severity', `Severity is ${humanize(filters.severity)}`])
  if (filters.disagreements_only) labels.push(['disagreements_only', 'Disagreements only'])
  if (filters.repository_id) labels.push(['repository_id', names.repository.get(filters.repository_id) ?? `Repository ${filters.repository_id}`])
  if (filters.reviewer_id) labels.push(['reviewer_id', names.reviewer.get(filters.reviewer_id) ?? `Reviewer ${filters.reviewer_id}`])
  if (filters.from_date) labels.push(['from_date', `From ${filters.from_date}`])
  if (filters.to_date) labels.push(['to_date', `Through ${filters.to_date}`])
  return labels
}

export function downloadError(error: unknown) {
  if (error instanceof ApiError && error.status === 413) return 'This download is too large. Narrow the filters and try again.'
  if (error instanceof ApiError && error.status === 429) {
    return error.retryAfterSeconds
      ? `Download limit reached. Try again in ${count(error.retryAfterSeconds, 'second')}.`
      : 'Download limit reached. Wait a few minutes and try again.'
  }
  return 'The download could not finish. Try again.'
}
