export type DiffLineKind = 'context' | 'added' | 'removed' | 'meta'
export type DiffLine = { kind: DiffLineKind; oldNumber: number | null; newNumber: number | null; text: string }
export type DiffHunk = { header: string; lines: DiffLine[] }
export type SplitRow = { old: DiffLine | null; new: DiffLine | null }
export type WordRange = [start: number, end: number]

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/** Reads a unified patch (as GitHub returns it per file) into hunks with line numbers and the +/- prefix stripped. */
export function parsePatch(patch: string): DiffHunk[] {
  const hunks: DiffHunk[] = []
  let current: DiffHunk | null = null
  let oldNumber = 0
  let newNumber = 0
  for (const raw of patch.split('\n')) {
    const header = HUNK_HEADER.exec(raw)
    if (header) {
      current = { header: raw, lines: [] }
      hunks.push(current)
      oldNumber = Number(header[1])
      newNumber = Number(header[2])
      continue
    }
    // A patch that does not start with a header still renders, as one unnamed hunk.
    if (!current) { current = { header: '', lines: [] }; hunks.push(current) }
    if (raw.startsWith('\\')) current.lines.push({ kind: 'meta', oldNumber: null, newNumber: null, text: raw.replace(/^\\ ?/, '') })
    else if (raw.startsWith('+')) current.lines.push({ kind: 'added', oldNumber: null, newNumber: newNumber++, text: raw.slice(1) })
    else if (raw.startsWith('-')) current.lines.push({ kind: 'removed', oldNumber: oldNumber++, newNumber: null, text: raw.slice(1) })
    else current.lines.push({ kind: 'context', oldNumber: oldNumber++, newNumber: newNumber++, text: raw.startsWith(' ') ? raw.slice(1) : raw })
  }
  // The split on a trailing newline leaves one empty context line that does not exist in the file.
  const last = hunks.at(-1)
  const tail = last?.lines.at(-1)
  if (last && tail && tail.kind === 'context' && tail.text === '' && patch.endsWith('\n')) last.lines.pop()
  return hunks.filter((hunk) => hunk.header || hunk.lines.length > 0)
}

/** Lines of both sides, row by row: each run of removed lines pairs with the added lines that follow it. */
export function toSplitRows(hunk: DiffHunk): SplitRow[] {
  const rows: SplitRow[] = []
  const lines = hunk.lines
  for (let index = 0; index < lines.length;) {
    const line = lines[index]
    if (line.kind === 'context' || line.kind === 'meta') {
      rows.push({ old: line, new: line })
      index += 1
      continue
    }
    const removed: DiffLine[] = []
    const added: DiffLine[] = []
    while (index < lines.length && lines[index].kind === 'removed') removed.push(lines[index++])
    while (index < lines.length && lines[index].kind === 'added') added.push(lines[index++])
    for (let row = 0; row < Math.max(removed.length, added.length); row += 1) rows.push({ old: removed[row] ?? null, new: added[row] ?? null })
  }
  return rows
}

/** The changed middle of a pair of lines, by common prefix and suffix. Null when the lines are too different to be worth marking. */
export function wordRanges(oldText: string, newText: string): { old: WordRange | null; new: WordRange | null } {
  const none = { old: null, new: null }
  if (oldText === newText) return none
  let start = 0
  const shortest = Math.min(oldText.length, newText.length)
  while (start < shortest && oldText[start] === newText[start]) start += 1
  let oldEnd = oldText.length
  let newEnd = newText.length
  while (oldEnd > start && newEnd > start && oldText[oldEnd - 1] === newText[newEnd - 1]) { oldEnd -= 1; newEnd -= 1 }
  const shared = start + (oldText.length - oldEnd)
  if (shared * 2 < Math.max(oldText.length, newText.length)) return none
  return { old: oldEnd > start ? [start, oldEnd] : null, new: newEnd > start ? [start, newEnd] : null }
}

/** Lines the viewer renders: hunk headers and the empty tail are not counted, so this matches what DiffTable's limit counts. */
export function countPatchLines(patch: string) {
  return parsePatch(patch).reduce((total, hunk) => total + hunk.lines.length, 0)
}
