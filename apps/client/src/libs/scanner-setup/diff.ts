import type { SetupFile } from './types'

export type Row = { number: number | null; mark: '+' | '-' | ''; text: string }

/** A file's lines. With a unified diff, file headers are skipped and numbering starts from each hunk's new-side range. */
export function rowsOf(file: SetupFile): Row[] {
  if (!file.diff) return file.content.split('\n').map((text, index) => ({ number: index + 1, mark: '', text }))
  const rows: Row[] = []
  let line = 0
  let inHunk = false
  for (const entry of file.diff.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(entry)
    if (hunk) { line = Number(hunk[1]) - 1; inHunk = true; continue }
    if (!inHunk || entry.startsWith('\\')) continue
    const mark = entry.startsWith('+') ? '+' : entry.startsWith('-') ? '-' : ''
    if (mark !== '-') line += 1
    rows.push({ number: mark === '-' ? null : line, mark, text: entry.slice(1) })
  }
  return rows
}
