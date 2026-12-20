/**
 * Pure text comparison for two stored policy versions.
 *
 * Lines are compared with a longest-common-subsequence pass; a run of changed
 * lines is paired one-to-one and diffed again at word level, so a small edit
 * only marks the words that changed. Long unchanged runs fold into a single
 * `fold` row with the hidden lines attached, for the UI to expand on demand.
 *
 * No framework imports, so it can be unit-tested with Node alone.
 */

export type TextDiffSegmentKind = 'equal' | 'added' | 'removed'

export type TextDiffSegment = {
  kind: TextDiffSegmentKind
  text: string
}

export type TextDiffLineKind = 'equal' | 'added' | 'removed' | 'changed'

export type TextDiffLine = {
  kind: TextDiffLineKind
  /** Inline parts in reading order: equal text, removed text, then added text. */
  segments: TextDiffSegment[]
  /** 1-based line number in the older text; null for a line only the newer text has. */
  fromLine: number | null
  /** 1-based line number in the newer text; null for a line only the older text has. */
  toLine: number | null
}

/** A collapsed run of unchanged lines; `lines` holds the rows to show when expanded. */
export type TextDiffFold = {
  kind: 'fold'
  count: number
  lines: TextDiffLine[]
}

export type TextDiffRow = TextDiffLine | TextDiffFold

export type TextDiffStats = {
  addedLines: number
  removedLines: number
  changedLines: number
  unchangedLines: number
  addedWords: number
  removedWords: number
}

export type VersionTextDiff = {
  rows: TextDiffRow[]
  stats: TextDiffStats
  identical: boolean
}

export type VersionDiffOptions = {
  /** Unchanged runs longer than this fold. Defaults to 6. */
  foldThreshold?: number
  /** Unchanged lines kept visible at each edge of a folded run. Defaults to 2. */
  contextLines?: number
}

export type ComparableVersion = {
  version: number
  description: string
  createdAt: string | null
}

/** What the compare view should show for a chosen pair of versions. */
export type VersionComparisonState = 'ready' | 'identical-text' | 'no-text' | 'first-version' | 'missing-legacy-text'

export function versionComparisonState(
  versions: ReadonlyArray<ComparableVersion>,
  from: ComparableVersion,
  to: ComparableVersion,
): VersionComparisonState {
  if (versions.length < 2) return 'first-version'
  const fromBlank = from.description.trim() === ''
  const toBlank = to.description.trim() === ''
  if (fromBlank && toBlank) return 'no-text'
  // Snapshots taken before policy text was stored have no timestamp and no text.
  // Treat them as unknown rather than claiming the whole of the other version was added.
  const hasLegacyBlank = (fromBlank && from.createdAt === null) || (toBlank && to.createdAt === null)
  if (hasLegacyBlank) return 'missing-legacy-text'
  if (toLines(from.description).join('\n') === toLines(to.description).join('\n')) return 'identical-text'
  return 'ready'
}

type SequenceOp<T> = { kind: 'equal' | 'added' | 'removed'; value: T }

const DEFAULT_FOLD_THRESHOLD = 6
const DEFAULT_CONTEXT_LINES = 2

export function diffVersionText(fromText: string, toText: string, options: VersionDiffOptions = {}): VersionTextDiff {
  const foldThreshold = options.foldThreshold ?? DEFAULT_FOLD_THRESHOLD
  const contextLines = options.contextLines ?? DEFAULT_CONTEXT_LINES
  const lineRows = buildLineRows(toLines(fromText), toLines(toText))
  const stats = computeStats(lineRows)
  return {
    rows: foldUnchangedRows(lineRows, foldThreshold, contextLines),
    stats,
    identical: stats.addedLines === 0 && stats.removedLines === 0 && stats.changedLines === 0,
  }
}

function toLines(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, '\n')
  if (!normalized) return []
  const lines = normalized.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

function diffSequence<T>(from: T[], to: T[]): SequenceOp<T>[] {
  const fromLength = from.length
  const toLength = to.length
  if (fromLength === 0) return to.map((value) => ({ kind: 'added', value }))
  if (toLength === 0) return from.map((value) => ({ kind: 'removed', value }))

  const lengths: number[][] = Array.from({ length: fromLength + 1 }, () => new Array<number>(toLength + 1).fill(0))
  for (let i = fromLength - 1; i >= 0; i--) {
    for (let j = toLength - 1; j >= 0; j--) {
      lengths[i][j] = from[i] === to[j]
        ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1])
    }
  }

  const operations: SequenceOp<T>[] = []
  let i = 0
  let j = 0
  while (i < fromLength && j < toLength) {
    if (from[i] === to[j]) {
      operations.push({ kind: 'equal', value: from[i] })
      i++
      j++
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      operations.push({ kind: 'removed', value: from[i] })
      i++
    } else {
      operations.push({ kind: 'added', value: to[j] })
      j++
    }
  }
  while (i < fromLength) {
    operations.push({ kind: 'removed', value: from[i] })
    i++
  }
  while (j < toLength) {
    operations.push({ kind: 'added', value: to[j] })
    j++
  }
  return operations
}

type NumberedLine = { lineNumber: number; text: string }

function buildLineRows(fromLines: string[], toLines: string[]): TextDiffLine[] {
  const operations = diffSequence(fromLines, toLines)
  const rows: TextDiffLine[] = []
  let fromNumber = 1
  let toNumber = 1
  let index = 0

  while (index < operations.length) {
    const operation = operations[index]
    if (operation.kind === 'equal') {
      rows.push({
        kind: 'equal',
        fromLine: fromNumber,
        toLine: toNumber,
        segments: [{ kind: 'equal', text: operation.value }],
      })
      fromNumber++
      toNumber++
      index++
      continue
    }

    const removed: NumberedLine[] = []
    const added: NumberedLine[] = []
    while (index < operations.length && operations[index].kind !== 'equal') {
      const changed = operations[index]
      if (changed.kind === 'removed') {
        removed.push({ lineNumber: fromNumber, text: changed.value })
        fromNumber++
      } else {
        added.push({ lineNumber: toNumber, text: changed.value })
        toNumber++
      }
      index++
    }

    const paired = Math.min(removed.length, added.length)
    for (let pair = 0; pair < paired; pair++) {
      const segments = diffWords(removed[pair].text, added[pair].text)
      const hasChange = segments.some((segment) => segment.kind !== 'equal')
      rows.push({
        kind: hasChange ? 'changed' : 'equal',
        fromLine: removed[pair].lineNumber,
        toLine: added[pair].lineNumber,
        segments,
      })
    }
    for (let rest = paired; rest < removed.length; rest++) {
      rows.push({
        kind: 'removed',
        fromLine: removed[rest].lineNumber,
        toLine: null,
        segments: [{ kind: 'removed', text: removed[rest].text }],
      })
    }
    for (let rest = paired; rest < added.length; rest++) {
      rows.push({
        kind: 'added',
        fromLine: null,
        toLine: added[rest].lineNumber,
        segments: [{ kind: 'added', text: added[rest].text }],
      })
    }
  }
  return rows
}

function tokenize(text: string): string[] {
  // Words keep their trailing whitespace so an inserted phrase stays one segment
  // instead of splitting on a space that accidentally matched the old text.
  return text.match(/\s+|\S+\s*/g) ?? []
}

function diffWords(from: string, to: string): TextDiffSegment[] {
  const operations = diffSequence(tokenize(from), tokenize(to))
  const segments: TextDiffSegment[] = []
  for (const operation of operations) {
    const kind: TextDiffSegmentKind = operation.kind
    const last = segments[segments.length - 1]
    if (last && last.kind === kind) last.text += operation.value
    else segments.push({ kind, text: operation.value })
  }
  return segments
}

function countWords(text: string): number {
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/).length : 0
}

function computeStats(rows: TextDiffLine[]): TextDiffStats {
  const stats: TextDiffStats = {
    addedLines: 0,
    removedLines: 0,
    changedLines: 0,
    unchangedLines: 0,
    addedWords: 0,
    removedWords: 0,
  }
  for (const row of rows) {
    if (row.kind === 'added') stats.addedLines++
    else if (row.kind === 'removed') stats.removedLines++
    else if (row.kind === 'changed') stats.changedLines++
    else stats.unchangedLines++
    for (const segment of row.segments) {
      if (segment.kind === 'added') stats.addedWords += countWords(segment.text)
      else if (segment.kind === 'removed') stats.removedWords += countWords(segment.text)
    }
  }
  return stats
}

function foldUnchangedRows(rows: TextDiffLine[], foldThreshold: number, contextLines: number): TextDiffRow[] {
  const folded: TextDiffRow[] = []
  let index = 0
  while (index < rows.length) {
    if (rows[index].kind !== 'equal') {
      folded.push(rows[index])
      index++
      continue
    }
    let end = index
    while (end < rows.length && rows[end].kind === 'equal') end++
    const run = rows.slice(index, end)
    const keep = Math.max(0, Math.min(contextLines, Math.floor(run.length / 2)))
    const hidden = run.slice(keep, run.length - keep)
    if (run.length <= foldThreshold || hidden.length <= 0) {
      folded.push(...run)
    } else {
      folded.push(...run.slice(0, keep))
      folded.push({ kind: 'fold', count: hidden.length, lines: hidden })
      folded.push(...run.slice(run.length - keep))
    }
    index = end
  }
  return folded
}
