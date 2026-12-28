import { formatCount } from '../format/index.ts'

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
  const noun = count === 1 ? '1 policy' : `${count} policies`
  const base = `Export ready. ${noun} in one file.`
  if (missing > 0) {
    return `${base} ${missing} ${missing === 1 ? 'was' : 'were'} deleted.`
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
        title: 'Too much history for one file',
        detail: `These policies have more than ${formatCount(POLICY_EXPORT_MAX_HISTORY)} history entries.`,
        hint: 'Add a filter, or select fewer policies.',
      }
    }
    const matchCount = /^(\d+)\s+policies match/i.exec(raw)?.[1]
    const detail = matchCount
      ? `${formatCount(Number(matchCount))} policies match. One file holds up to ${POLICY_EXPORT_MAX_POLICIES}.`
      : `One file holds up to ${POLICY_EXPORT_MAX_POLICIES} policies.`
    return {
      kind: 'too_many_policies',
      title: 'Too many policies for one file',
      detail,
      hint: 'Add a filter, or select the policies you need.',
    }
  }
  if (info.status === 429) {
    const seconds = info.retryAfterSeconds ?? 60
    const minutes = Math.max(1, Math.ceil(seconds / 60))
    return {
      kind: 'rate_limited',
      message: `You can export again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
      retryAfterSeconds: seconds,
    }
  }
  if (info.status === 403) {
    return { kind: 'forbidden', message: POLICY_EXPORT_FORBIDDEN_MESSAGE }
  }
  if (info.status === 404) {
    return {
      kind: 'empty',
      message: info.message || 'These policies are no longer in this workspace. Reload the list.',
    }
  }
  if (info.status === 0) {
    return { kind: 'offline', message: POLICY_EXPORT_OFFLINE_MESSAGE }
  }
  if (info.status === 409 && info.reason === 'incomplete') {
    return { kind: 'incomplete', message: POLICY_EXPORT_INCOMPLETE_MESSAGE }
  }
  return { kind: 'unknown', message: POLICY_EXPORT_GENERIC_MESSAGE }
}
