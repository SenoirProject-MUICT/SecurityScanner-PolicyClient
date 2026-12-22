import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/libs/utils'
import type { SetupFile, SetupPreview } from '@/libs/scanner-setup'

const ACTION_LABEL = { create: 'New', update: 'Update', unchanged: 'No change' } as const

type Row = { number: number | null; mark: '+' | '-' | ''; text: string }

/** A file's lines. With a unified diff, file headers are skipped and numbering starts from each hunk's new-side range. */
function rowsOf(file: SetupFile): Row[] {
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

function CodeLines({ file }: { file: SetupFile }) {
  return <div className="max-h-[28rem] overflow-auto rounded-[var(--radius-control)] border-control bg-muted/40 py-2 font-mono text-xs leading-5">
    <table className="w-full border-collapse"><tbody>
      {rowsOf(file).map((row, index) => <tr key={index} className={cn(row.mark === '+' && 'bg-[var(--success-surface,transparent)] text-[var(--success-text)]', row.mark === '-' && 'text-[var(--danger-text)]')}>
        <td aria-hidden="true" className="w-10 select-none px-2 text-right text-muted-foreground tabular-nums">{row.number ?? ''}</td>
        <td className="w-4 select-none text-center">{row.mark === '-' ? '−' : row.mark}</td>
        <td className="whitespace-pre pr-3">{row.text}</td>
      </tr>)}
    </tbody></table>
  </div>
}

/** Both files the pull request would add or change, one tab each, rewriting as the choices change. */
export function FilePreview({ preview, isLoading, isUpdating, error, onRetry }: { preview: SetupPreview | null; isLoading: boolean; isUpdating: boolean; error: string; onRetry: () => void }) {
  if (isLoading || (!preview && !error)) return <div role="status" aria-label="Loading the files" className="flex flex-col gap-2"><Skeleton className="h-9 w-64" /><Skeleton className="h-56 w-full" /></div>
  if (!preview) return <p role="alert" className="text-[var(--danger-text)]">{error} <button type="button" className="underline" onClick={onRetry}>Try again</button></p>
  const [first] = preview.files
  return <div aria-busy={isUpdating} className={cn('transition-opacity', isUpdating && 'opacity-60')}>
    <Tabs defaultValue={first?.path}>
      <TabsList aria-label="Files in the pull request" className="h-auto flex-wrap justify-start">
        {preview.files.map((file) => <TabsTrigger key={file.path} value={file.path} className="max-sm:min-h-11"><span className="font-mono text-xs">{file.path}</span><span className="ml-1.5 text-xs text-muted-foreground">{ACTION_LABEL[file.action]}</span></TabsTrigger>)}
      </TabsList>
      {preview.files.map((file) => <TabsContent key={file.path} value={file.path}><CodeLines file={file} /></TabsContent>)}
    </Tabs>
    {error && <p role="alert" className="mt-2 text-[var(--danger-text)]">{error}</p>}
  </div>
}
