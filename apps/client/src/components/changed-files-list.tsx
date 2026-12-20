import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Columns2, ExternalLink, Rows2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CopyButton } from '@/components/ui/copy-button'
import { FileTree, FileTreeActions, FileTreeFile, FileTreeFolder } from '@/components/ai-elements/file-tree'
import { DiffTable } from '@/components/diff/diff-table'
import { cn } from '@/libs/utils'
import { changedFileStatusMeta } from '@/libs/repositories/files'
import { buildFileTree, collectFolderPaths, type FileTreeNode } from '@/libs/repositories/file-tree'
import { countPatchLines } from '@/libs/repositories/diff'
import { useDiffView, type DiffView } from '@/libs/repositories/use-diff-view'
import type { ChangedFile, ChangedFileSummary } from '@/libs/repositories'

const PAGE_LINES = 400
const HUGE_FILE_LINES = 2000
const generatedPattern = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$|\.min\.js$|\.map$|\.snap$|(^|\/)dist\//

type ChangedFilesListProps = { files: ChangedFile[]; summary: ChangedFileSummary; requestUrl: string }

const isGenerated = (file: ChangedFile) => generatedPattern.test(file.path)

function initialOpen(files: ChangedFile[], summary: ChangedFileSummary) {
  const small = files.length <= 10 && summary.additions + summary.deletions <= 1500
  return Object.fromEntries(files.map((file, index) => [file.id, !isGenerated(file) && (small || index === 0)]))
}

export function ChangedFilesList({ files, summary, requestUrl }: ChangedFilesListProps) {
  const { view, choose, canChoose } = useDiffView()
  const [open, setOpen] = useState<Record<string, boolean>>(() => initialOpen(files, summary))
  const [selectedPath, setSelectedPath] = useState<string | undefined>(() => files[0]?.path)
  const tree = useMemo(() => buildFileTree(files), [files])
  const defaultExpanded = useMemo(() => collectFolderPaths(tree), [tree])
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(defaultExpanded))

  useEffect(() => {
    setOpen((current) => {
      const defaults = initialOpen(files, summary)
      let changed = false
      const next = { ...current }
      for (const file of files) {
        if (!(file.id in next)) {
          next[file.id] = defaults[file.id]
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [files, summary])

  useEffect(() => {
    setExpanded((current) => {
      const next = new Set(current)
      let changed = false
      for (const path of defaultExpanded) {
        if (!next.has(path)) {
          next.add(path)
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [defaultExpanded])

  useEffect(() => {
    if (files.length === 0) return
    setSelectedPath((current) => (current && files.some((file) => file.path === current) ? current : files[0].path))
  }, [files])

  const allOpen = files.length > 0 && files.every((file) => open[file.id])
  const setAll = (value: boolean) => setOpen(Object.fromEntries(files.map((file) => [file.id, value])))

  function selectFile(path: string) {
    setSelectedPath(path)
    const file = files.find((item) => item.path === path)
    if (!file) return
    setOpen((current) => ({ ...current, [file.id]: true }))
    window.requestAnimationFrame(() => document.getElementById(`file-${file.id}`)?.scrollIntoView({ block: 'nearest' }))
  }

  return <section aria-labelledby="changed-files-heading" className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h2 id="changed-files-heading" className="text-lg font-medium">Changed files</h2>
      <p className="text-sm text-muted-foreground tabular-nums">
        {summary.total} {summary.total === 1 ? 'file' : 'files'}{' · '}
        <span className="font-mono font-medium text-[var(--success-text)]">+{summary.additions}</span> <span className="font-mono font-medium text-[var(--danger-text)]">−{summary.deletions}</span>
      </p>
      {files.length > 0 && <div className="ml-auto flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={() => setAll(!allOpen)}>{allOpen ? 'Collapse all' : 'Expand all'}</Button>
        {canChoose && <DiffViewToggle view={view} onChange={choose} />}
      </div>}
    </div>
    {files.length === 0 && <p className="text-sm text-muted-foreground">No changed files were imported for this pull request.</p>}
    {files.length > 0 && <div className="flex flex-col gap-4 xl:grid xl:grid-cols-[minmax(240px,280px)_minmax(0,1fr)] xl:items-start xl:gap-5">
      <FileTree
        aria-label="Changed files tree"
        expanded={expanded}
        onExpandedChange={setExpanded}
        selectedPath={selectedPath}
        onSelect={selectFile}
        className="max-h-[420px] overflow-y-auto xl:sticky xl:top-4 xl:max-h-[calc(100dvh-6rem)]"
      >
        <FileTreeNodes nodes={tree} />
      </FileTree>
      <ul className="-mx-5 flex min-w-0 flex-col gap-3 sm:mx-0">{files.map((file) => <li key={file.id} id={`file-${file.id}`} className="scroll-mt-4">
        <ChangedFileBox file={file} view={view} requestUrl={requestUrl} open={Boolean(open[file.id])} onToggle={() => setOpen((current) => ({ ...current, [file.id]: !current[file.id] }))} />
      </li>)}</ul>
    </div>}
  </section>
}

function FileTreeNodes({ nodes }: { nodes: FileTreeNode[] }) {
  return <>
    {nodes.map((node) => node.kind === 'folder'
      ? <FileTreeFolder key={node.path} path={node.path} name={node.name}>
        <FileTreeNodes nodes={node.children} />
      </FileTreeFolder>
      : <FileTreeFile
        key={node.path}
        path={node.path}
        name={node.name}
        title={node.file.previousPath ? `${node.file.previousPath} → ${node.file.path}` : node.file.path}
      >
        <FileTreeActions className="tabular-nums">
          <span className="text-[var(--success-text)]">+{node.file.additions}</span>
          <span className="text-[var(--danger-text)]">−{node.file.deletions}</span>
        </FileTreeActions>
      </FileTreeFile>)}
  </>
}

function DiffViewToggle({ view, onChange }: { view: DiffView; onChange: (view: DiffView) => void }) {
  const options = [['split', 'Split', Columns2], ['unified', 'Unified', Rows2]] as const
  return <div role="radiogroup" aria-label="Diff view" className="inline-flex rounded-[var(--radius-control,0.5rem)] border p-0.5">
    {options.map(([value, label, Icon]) => <label key={value} className={cn('relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50', view === value ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}>
      <input type="radio" name="diff-view" value={value} checked={view === value} onChange={() => onChange(value)} className="absolute inset-0 cursor-pointer opacity-0" />
      <Icon aria-hidden="true" className="size-3.5" />{label}
    </label>)}
  </div>
}

function ChangedFileBox({ file, view, requestUrl, open, onToggle }: { file: ChangedFile; view: DiffView; requestUrl: string; open: boolean; onToggle: () => void }) {
  const [limit, setLimit] = useState(PAGE_LINES)
  const [loadHuge, setLoadHuge] = useState(false)
  const lines = useMemo(() => (file.patch === null ? 0 : countPatchLines(file.patch)), [file.patch])
  const huge = lines > HUGE_FILE_LINES && !loadHuge
  return <Collapsible open={open} onOpenChange={onToggle} className="overflow-hidden border-y bg-card text-card-foreground sm:rounded-[var(--radius-surface,0.75rem)] sm:border" style={{ contentVisibility: 'auto', containIntrinsicSize: `auto ${Math.max(lines, 3) * 20 + 48}px` }}>
    <div className="flex min-h-12 items-center gap-2 bg-[var(--surface-subtle)] pr-2 text-sm sm:min-h-11">
      <CollapsibleTrigger className="flex min-h-12 min-w-0 flex-1 items-center gap-2 px-3 text-left focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:min-h-11">
        <ChevronRight aria-hidden="true" className={cn('size-4 shrink-0 transition-transform duration-[var(--motion-fast,120ms)] motion-reduce:transition-none', open && 'rotate-90')} />
        <span className="min-w-0 flex-1 truncate font-mono text-[13px]" title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}>
          {file.previousPath ? <><span className="text-muted-foreground">{file.previousPath}</span> → {file.path}</> : file.path}
        </span>
        <span className="shrink-0 rounded border px-1.5 text-xs leading-5 text-muted-foreground">{changedFileStatusMeta[file.status].label}</span>
        {isGenerated(file) && <span className="shrink-0 rounded border px-1.5 text-xs leading-5 text-muted-foreground">Generated</span>}
        <span className="shrink-0 font-mono text-xs font-medium text-[var(--success-text)]">+{file.additions}</span>
        <span className="shrink-0 font-mono text-xs font-medium text-[var(--danger-text)]">−{file.deletions}</span>
      </CollapsibleTrigger>
      <CopyButton content={file.path} variant="ghost" size="icon-sm" aria-label={`Copy path ${file.path}`} className="size-11 sm:size-8" />
    </div>
    <CollapsibleContent className="border-t">
      {file.patch === null
        ? <p className="flex flex-wrap items-center gap-2 p-3 text-sm text-muted-foreground">The diff is not available for this file. GitHub does not return a patch for binary or very large files.
            <a href={requestUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline">View it on GitHub<ExternalLink aria-hidden="true" className="size-3.5" /></a></p>
        : huge
          ? <p className="flex flex-wrap items-center gap-3 p-3 text-sm text-muted-foreground">This file has {lines} changed lines.<Button variant="outline" size="sm" onClick={() => setLoadHuge(true)}>Load diff</Button></p>
          : <>
            <DiffTable patch={file.patch} view={view} limit={limit} />
            {lines > limit && <Button variant="ghost" className="h-11 w-full rounded-none border-t" onClick={() => setLimit(limit + PAGE_LINES)}>Show {Math.min(PAGE_LINES, lines - limit)} more lines ({lines - limit} hidden)</Button>}
          </>}
    </CollapsibleContent>
  </Collapsible>
}
