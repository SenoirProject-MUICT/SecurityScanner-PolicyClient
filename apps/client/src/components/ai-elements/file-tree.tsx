import { createContext, useCallback, useContext, useMemo, useState, type HTMLAttributes, type ReactNode } from 'react'
import { ChevronRight, FileText, Folder, FolderOpen } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/libs/utils'

type FileTreeContextValue = {
  expandedPaths: Set<string>
  togglePath: (path: string) => void
  selectedPath?: string
  onSelect?: (path: string) => void
}

const FileTreeContext = createContext<FileTreeContextValue | null>(null)

function useFileTreeContext(componentName: string): FileTreeContextValue {
  const context = useContext(FileTreeContext)
  if (!context) {
    throw new Error(`${componentName} must be used within <FileTree>.`)
  }
  return context
}

export type FileTreeProps = Omit<HTMLAttributes<HTMLDivElement>, 'onSelect'> & {
  expanded?: Set<string>
  defaultExpanded?: Set<string>
  onExpandedChange?: (expanded: Set<string>) => void
  selectedPath?: string
  onSelect?: (path: string) => void
}

export function FileTree({
  expanded,
  defaultExpanded,
  onExpandedChange,
  selectedPath,
  onSelect,
  className,
  children,
  ...props
}: FileTreeProps) {
  const [internalExpanded, setInternalExpanded] = useState<Set<string>>(
    () => new Set(defaultExpanded),
  )
  const expandedPaths = expanded ?? internalExpanded

  const togglePath = useCallback(
    (path: string) => {
      const next = new Set(expandedPaths)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      if (expanded === undefined) setInternalExpanded(next)
      onExpandedChange?.(next)
    },
    [expanded, expandedPaths, onExpandedChange],
  )

  const value = useMemo<FileTreeContextValue>(
    () => ({ expandedPaths, togglePath, selectedPath, onSelect }),
    [expandedPaths, togglePath, selectedPath, onSelect],
  )

  return (
    <FileTreeContext.Provider value={value}>
      <div
        role="tree"
        data-slot="file-tree"
        className={cn(
          'rounded-[var(--radius-surface,0.75rem)] border bg-card p-2 font-mono text-xs text-card-foreground',
          className,
        )}
        {...props}
      >
        <div className="flex flex-col gap-0.5">{children}</div>
      </div>
    </FileTreeContext.Provider>
  )
}

export type FileTreeFolderProps = HTMLAttributes<HTMLDivElement> & {
  path: string
  name: string
  trailing?: ReactNode
}

export function FileTreeFolder({
  path,
  name,
  trailing,
  className,
  children,
  ...props
}: FileTreeFolderProps) {
  const { expandedPaths, togglePath } = useFileTreeContext('FileTreeFolder')
  const isExpanded = expandedPaths.has(path)

  return (
    <Collapsible
      role="treeitem"
      aria-expanded={isExpanded}
      data-slot="file-tree-folder"
      open={isExpanded}
      onOpenChange={() => togglePath(path)}
      className={cn('flex flex-col', className)}
      {...props}
    >
      <CollapsibleTrigger className="flex min-h-10 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-muted-foreground transition-colors duration-150 outline-none hover:bg-muted/70 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none sm:min-h-8">
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none',
            isExpanded && 'rotate-90',
          )}
        />
        <FileTreeIcon>
          {isExpanded ? (
            <FolderOpen aria-hidden="true" className="size-3.5 text-muted-foreground" />
          ) : (
            <Folder aria-hidden="true" className="size-3.5 text-muted-foreground" />
          )}
        </FileTreeIcon>
        <FileTreeName>{name}</FileTreeName>
        {trailing}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div
          role="group"
          className="ml-2.5 flex flex-col gap-0.5 border-l border-border/60 pl-2.5 pt-0.5"
        >
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

export type FileTreeFileProps = HTMLAttributes<HTMLDivElement> & {
  path: string
  name: string
  icon?: ReactNode
  title?: string
}

export function FileTreeFile({
  path,
  name,
  icon,
  title,
  className,
  children,
  ...props
}: FileTreeFileProps) {
  const { selectedPath, onSelect } = useFileTreeContext('FileTreeFile')
  const isSelected = selectedPath === path

  return (
    <div
      role="treeitem"
      aria-selected={isSelected}
      data-slot="file-tree-file"
      data-selected={isSelected || undefined}
      className={cn('flex items-center gap-1', className)}
      {...props}
    >
      <button
        type="button"
        title={title ?? path}
        onClick={() => onSelect?.(path)}
        className={cn(
          'flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left transition-colors duration-150 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none sm:min-h-8',
          isSelected
            ? 'bg-muted font-medium text-foreground'
            : 'text-foreground/90 hover:bg-muted/60',
        )}
      >
        <span aria-hidden="true" className="size-3.5 shrink-0" />
        <FileTreeIcon>
          {icon ?? <FileText aria-hidden="true" className="size-3.5 text-muted-foreground" />}
        </FileTreeIcon>
        <FileTreeName>{name}</FileTreeName>
        {children}
      </button>
    </div>
  )
}

export function FileTreeIcon({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="file-tree-icon"
      className={cn('inline-flex shrink-0 items-center justify-center', className)}
      {...props}
    />
  )
}

export function FileTreeName({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="file-tree-name"
      className={cn('min-w-0 flex-1 truncate', className)}
      {...props}
    />
  )
}

export function FileTreeActions({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="file-tree-actions"
      className={cn('ml-auto flex shrink-0 items-center gap-1.5', className)}
      {...props}
    />
  )
}
