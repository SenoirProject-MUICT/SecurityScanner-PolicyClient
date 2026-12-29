import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/libs/utils'
import { parsePatch, toSplitRows, wordRanges, type DiffHunk, type DiffLine, type WordRange } from '@/libs/repositories/diff'
import type { DiffView } from '@/libs/repositories/use-diff-view'

const rowTone = {
  added: 'bg-[var(--success-surface)]',
  removed: 'bg-[var(--danger-surface)]',
  context: '',
  meta: '',
} as const
const gutterTone = { added: 'text-[var(--success-text)]', removed: 'text-[var(--danger-text)]', context: 'text-muted-foreground', meta: 'text-muted-foreground' } as const
const wordTone = { added: 'bg-[var(--success-border)]', removed: 'bg-[var(--danger-border)]', context: '', meta: '' } as const
const marker = { added: '+', removed: '−', context: '', meta: '' } as const
const markerKeys = { added: 'changedFiles.diff.marker.added', removed: 'changedFiles.diff.marker.removed', context: 'changedFiles.diff.marker.unchanged', meta: 'changedFiles.diff.marker.note' } as const

type Ranges = Map<DiffLine, WordRange>

function rangesOf(hunks: DiffHunk[]): Ranges {
  const map: Ranges = new Map()
  for (const hunk of hunks) for (const row of toSplitRows(hunk)) {
    if (row.old?.kind !== 'removed' || row.new?.kind !== 'added') continue
    const ranges = wordRanges(row.old.text, row.new.text)
    if (ranges.old) map.set(row.old, ranges.old)
    if (ranges.new) map.set(row.new, ranges.new)
  }
  return map
}

function Code({ line, ranges }: { line: DiffLine; ranges: Ranges }) {
  const range = ranges.get(line)
  if (!range) return <>{line.text}</>
  return <>{line.text.slice(0, range[0])}<mark className={cn('rounded-sm text-inherit', wordTone[line.kind])}>{line.text.slice(range[0], range[1])}</mark>{line.text.slice(range[1])}</>
}

const gutter = 'select-none px-2 text-right align-top tabular-nums w-8 min-w-8 sm:w-12 sm:min-w-12'

/** Shows the first `limit` lines of a patch, as one table. The marker cell carries the words added/removed, so colour is never the only signal. */
export function DiffTable({ patch, view, limit }: { patch: string; view: DiffView; limit: number }) {
  const { t } = useTranslation('reviews')
  const { hunks, ranges } = useMemo(() => {
    const parsed = parsePatch(patch)
    const cut: DiffHunk[] = []
    let remaining = limit
    for (const hunk of parsed) {
      if (remaining <= 0) break
      cut.push({ ...hunk, lines: hunk.lines.slice(0, remaining) })
      remaining -= hunk.lines.length
    }
    return { hunks: cut, ranges: rangesOf(cut) }
  }, [patch, limit])

  return view === 'split'
    ? <div className="overflow-x-auto"><table aria-label={t('changedFiles.diff.sideBySide')} className="w-full table-fixed border-collapse font-mono text-xs leading-5">
      <colgroup><col className="w-12" /><col className="w-4" /><col /><col className="w-12" /><col className="w-4" /><col /></colgroup>
      <thead className="sr-only"><tr><th>{t('changedFiles.diff.oldLine')}</th><th>{t('changedFiles.diff.change')}</th><th>{t('changedFiles.diff.oldCode')}</th><th>{t('changedFiles.diff.newLine')}</th><th>{t('changedFiles.diff.change')}</th><th>{t('changedFiles.diff.newCode')}</th></tr></thead>
      <tbody>{hunks.map((hunk, hunkIndex) => <SplitHunk key={hunkIndex} hunk={hunk} ranges={ranges} />)}</tbody>
    </table></div>
    : <div className="overflow-x-auto"><table aria-label={t('changedFiles.diff.oneColumn')} className="w-full border-collapse font-mono text-xs leading-5">
      <thead className="sr-only"><tr><th>{t('changedFiles.diff.oldLine')}</th><th>{t('changedFiles.diff.newLine')}</th><th>{t('changedFiles.diff.change')}</th><th>{t('changedFiles.diff.code')}</th></tr></thead>
      <tbody>{hunks.map((hunk, hunkIndex) => <UnifiedHunk key={hunkIndex} hunk={hunk} ranges={ranges} />)}</tbody>
    </table></div>
}

function HunkHeader({ text, span }: { text: string; span: number }) {
  return text ? <tr className="bg-[var(--info-surface)] text-[var(--info-text)]"><td colSpan={span} className="px-3 py-0.5 whitespace-pre">{text}</td></tr> : null
}

function UnifiedHunk({ hunk, ranges }: { hunk: DiffHunk; ranges: Ranges }) {
  const { t } = useTranslation('reviews')
  return <>
    <HunkHeader text={hunk.header} span={4} />
    {hunk.lines.map((line, index) => <tr key={index} className={rowTone[line.kind]}>
      <td className={cn(gutter, gutterTone[line.kind])}>{line.oldNumber}</td>
      <td className={cn(gutter, gutterTone[line.kind])}>{line.newNumber}</td>
      <td className={cn('w-4 select-none text-center align-top', gutterTone[line.kind])}><span aria-hidden="true">{marker[line.kind]}</span><span className="sr-only">{t(markerKeys[line.kind])}</span></td>
      <td className="pr-3 whitespace-pre"><Code line={line} ranges={ranges} /></td>
    </tr>)}
  </>
}

function Side({ line, ranges, divider }: { line: DiffLine | null; ranges: Ranges; divider?: boolean }) {
  const { t } = useTranslation('reviews')
  const edge = divider ? 'border-l' : ''
  if (!line) return <><td className={cn('select-none bg-[var(--surface-subtle)]', edge)} /><td className="bg-[var(--surface-subtle)]" /><td className="bg-[var(--surface-subtle)]"><span className="sr-only">{t('changedFiles.diff.empty')}</span></td></>
  return <>
    <td className={cn(gutter, edge, rowTone[line.kind], gutterTone[line.kind])}>{line.kind === 'added' ? line.newNumber : line.oldNumber}</td>
    <td className={cn('select-none text-center align-top', rowTone[line.kind], gutterTone[line.kind])}><span aria-hidden="true">{marker[line.kind]}</span><span className="sr-only">{t(markerKeys[line.kind])}</span></td>
    <td className={cn('pr-3 align-top whitespace-pre-wrap [overflow-wrap:anywhere]', rowTone[line.kind])}><Code line={line} ranges={ranges} /></td>
  </>
}

function SplitHunk({ hunk, ranges }: { hunk: DiffHunk; ranges: Ranges }) {
  const rows = useMemo(() => toSplitRows(hunk), [hunk])
  return <>
    <HunkHeader text={hunk.header} span={6} />
    {rows.map((row, index) => <tr key={index}>
      <Side line={row.old} ranges={ranges} />
      {/* A context line is the same line on both sides; the new side numbers from the new file. */}
      {row.new && row.new === row.old
        ? <><td className={cn(gutter, 'border-l', gutterTone.context)}>{row.new.newNumber}</td><td /><td className="pr-3 align-top whitespace-pre-wrap [overflow-wrap:anywhere]"><Code line={row.new} ranges={ranges} /></td></>
        : <Side line={row.new} ranges={ranges} divider />}
    </tr>)}
  </>
}
