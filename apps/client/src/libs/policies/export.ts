import { formatCount } from '../format/index.ts'
import i18n from '../i18n/index.ts'

export const POLICY_EXPORT_MAX_POLICIES = 500
export const POLICY_EXPORT_MAX_HISTORY = 10_000
export const POLICY_EXPORT_INCOMPLETE_MESSAGE = 'The export was cut short. Nothing was saved. Try again.'
export const POLICY_EXPORT_FORBIDDEN_MESSAGE = 'You can’t export policies any more. Ask the workspace owner.'
export const POLICY_EXPORT_OFFLINE_MESSAGE = 'Could not reach Zentra. Check your connection and try again.'
export const POLICY_EXPORT_GENERIC_MESSAGE = 'The file couldn’t be prepared. Nothing was exported.'

export type ExportRequestBody = { policyIds?: string[]; localDate?: string }

/**
 * Builds the JSON body for POST /api/v1/policies/export.
 * Omits `policyIds` when exporting the whole workspace (the server forbids unknown fields and empty arrays).
 */
export function buildExportBody(input: ExportRequestBody): ExportRequestBody {
  const body: ExportRequestBody = {}
  if (input.policyIds !== undefined) body.policyIds = input.policyIds
  if (input.localDate !== undefined) body.localDate = input.localDate
  return body
}

/** Parses a non-negative integer response header strictly; rejects blanks, negatives, decimals, or extra text. */
export function parseExportCount(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  if (!/^\d+$/.test(text)) return null
  const parsed = Number(text)
  return Number.isSafeInteger(parsed) ? parsed : null
}

/** Exact trailer written by the backend (`services/policy_export.py`). */
export function exportEndMarker(count: number): string {
  const noun = count === 1 ? '1 policy' : `${count} policies`
  return `\n---\n\nEnd of file: ${noun}.\n`
}

/** True only when the downloaded Markdown finishes with the exact end marker matching `X-Policy-Count`. */
export function verifyExportComplete(text: string, expectedCount: number): boolean {
  if (!Number.isSafeInteger(expectedCount) || expectedCount <= 0) return false
  return text.endsWith(exportEndMarker(expectedCount))
}

export function exportDoneMessage(count: number, missing: number): string {
  const base = count === 1 ? i18n.t('policies:export.doneOne') : i18n.t('policies:export.doneMany', { n: count })
  if (missing > 0) {
    return i18n.t(missing === 1 ? 'policies:export.doneMissingOne' : 'policies:export.doneMissingMany', { base, n: missing })
  }
  return base
}

/** Mirrors the backend's `_filename` rule for mock exports and fallbacks. */
export function formatPolicyExportFilename(workspaceName: string, date: string): string {
  const slug = workspaceName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '')
  return ['zentra-policies', slug, date].filter(Boolean).join('-') + '.md'
}

export type ExportFailure =
  | { kind: 'too_many_policies'; title: string; detail: string; hint: string }
  | { kind: 'too_many_history'; title: string; detail: string; hint: string }
  | { kind: 'rate_limited'; message: string; retryAfterSeconds: number }
  | { kind: 'forbidden'; message: string }
  | { kind: 'empty'; message: string }
  | { kind: 'offline'; message: string }
  | { kind: 'incomplete'; message: string }
  | { kind: 'unknown'; message: string }

type ErrorLike = {
  status?: number
  reason?: string
  message?: string
  retryAfterSeconds?: number
}

function asErrorLike(error: unknown): ErrorLike {
  if (!error || typeof error !== 'object') return {}
  const record = error as Record<string, unknown>
  return {
    status: typeof record.status === 'number' ? record.status : undefined,
    reason: typeof record.reason === 'string' ? record.reason : undefined,
    message: typeof record.message === 'string' ? record.message : undefined,
    retryAfterSeconds: typeof record.retryAfterSeconds === 'number' ? record.retryAfterSeconds : undefined,
  }
}

export function classifyExportError(error: unknown): ExportFailure {
  const info = asErrorLike(error)
  if (info.status === 413) {
    const raw = info.message ?? ''
    if (/history/i.test(raw)) {
      return {
        kind: 'too_many_history',
        title: i18n.t('policies:export.err.historyTitle'),
        detail: i18n.t('policies:export.err.historyDetail', { n: formatCount(POLICY_EXPORT_MAX_HISTORY) }),
        hint: i18n.t('policies:export.err.historyHint'),
      }
    }
    const matchCount = /^(\d+)\s+policies match/i.exec(raw)?.[1]
    const detail = matchCount
      ? i18n.t('policies:export.err.tooManyDetailMatch', { n: formatCount(Number(matchCount)), max: POLICY_EXPORT_MAX_POLICIES })
      : i18n.t('policies:export.err.tooManyDetailDefault', { max: POLICY_EXPORT_MAX_POLICIES })
    return {
      kind: 'too_many_policies',
      title: i18n.t('policies:export.err.tooManyTitle'),
      detail,
      hint: i18n.t('policies:export.err.tooManyHint'),
    }
  }
  if (info.status === 429) {
    const seconds = info.retryAfterSeconds ?? 60
    const minutes = Math.max(1, Math.ceil(seconds / 60))
    return {
      kind: 'rate_limited',
      message: i18n.t(minutes === 1 ? 'policies:export.err.rateOne' : 'policies:export.err.rateMany', { n: minutes }),
      retryAfterSeconds: seconds,
    }
  }
  if (info.status === 403) {
    return { kind: 'forbidden', message: i18n.t('policies:export.err.forbidden') }
  }
  if (info.status === 404) {
    return {
      kind: 'empty',
      message: info.message || i18n.t('policies:export.err.empty'),
    }
  }
  if (info.status === 0) {
    return { kind: 'offline', message: i18n.t('policies:export.err.offline') }
  }
  if (info.status === 409 && info.reason === 'incomplete') {
    return { kind: 'incomplete', message: i18n.t('policies:export.err.incomplete') }
  }
  return { kind: 'unknown', message: i18n.t('policies:export.err.generic') }
}
