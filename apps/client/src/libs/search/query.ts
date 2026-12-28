export const MAX_QUERY_LENGTH = 100
export const MIN_TEXT_LENGTH = 2
export const SERVER_SEARCH_DEBOUNCE_MS = 200

const PR_NUMBER_RE = /^#?([0-9]+)$/

export type HighlightSegment = { text: string; match: boolean }

export function normalizeServerQuery(raw: string): string {
  return raw.trim().slice(0, MAX_QUERY_LENGTH)
}

/**
 * Mirrors the server's `parse_query` rules so we do not send requests that can never match:
 * single digits and `#123` match pull request numbers; other text needs at least 2 characters.
 */
export function shouldQueryServer(raw: string): boolean {
  const cleaned = normalizeServerQuery(raw)
  if (!cleaned) return false
  if (PR_NUMBER_RE.test(cleaned)) return true
  return cleaned.length >= MIN_TEXT_LENGTH
}

/** Splits `text` into plain text segments so matches are rendered as React nodes, never HTML. */
export function highlightSegments(text: string, rawQuery: string): HighlightSegment[] {
  const query = rawQuery.trim()
  if (!query || !text) return [{ text, match: false }]
  const needle = query.toLowerCase()
  const lower = text.toLowerCase()
  const index = lower.indexOf(needle)
  if (index < 0) return [{ text, match: false }]
  const segments: HighlightSegment[] = []
  if (index > 0) segments.push({ text: text.slice(0, index), match: false })
  segments.push({ text: text.slice(index, index + query.length), match: true })
  if (index + query.length < text.length) {
    segments.push({ text: text.slice(index + query.length), match: false })
  }
  return segments
}

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

/** Formats a waiting review's age like the approved design ("Waiting, 3 days"). */
export function formatWaitingLabel(createdAt: string | null | undefined, now = Date.now()): string {
  if (!createdAt) return 'Waiting'
  const createdMs = Date.parse(createdAt)
  if (!Number.isFinite(createdMs)) return 'Waiting'
  const elapsedMs = Math.max(0, now - createdMs)
  const days = Math.floor(elapsedMs / DAY_MS)
  if (days >= 2) return `Waiting, ${days} days`
  if (days === 1) return 'Waiting, 1 day'
  const hours = Math.floor(elapsedMs / HOUR_MS)
  if (hours >= 2) return `Waiting, ${hours} hours`
  if (hours === 1) return 'Waiting, 1 hour'
  return 'Waiting'
}
