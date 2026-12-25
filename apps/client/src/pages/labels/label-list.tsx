import { useRef, useState, type KeyboardEvent } from 'react'
import { ArrowUpRight, Pencil, Trash2 } from 'lucide-react'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { LabelDot } from './label-dot'
import { labelKey, policyCountText, type LabelEntry } from './types'

type Actions = {
  canManage: boolean
  /** `reveal` brings the open label into view; arrow keys leave the list where it is. */
  onSelect: (entry: LabelEntry, reveal?: boolean) => void
  onEdit: (entry: LabelEntry) => void
  onDelete: (entry: LabelEntry) => void
  onShowPolicies: (entry: LabelEntry) => void
}

type Props = Actions & {
  entries: LabelEntry[]
  /** The label open beside the list, if one is. */
  openKey?: string
  countsKnown: boolean
}

/** The labels, as one Tab stop: Up and Down open the label above or below. */
export function LabelList({ entries, openKey, countsKnown, ...actions }: Props) {
  const list = useRef<HTMLUListElement>(null)
  const openIndex = entries.findIndex((entry) => labelKey(entry) === openKey)

  function move(event: KeyboardEvent, index: number) {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = entries[index + step]
    if (!next) return
    actions.onSelect(next)
    list.current?.querySelectorAll('button')[index + step]?.focus()
  }

  return <ul ref={list} className="labels-list" aria-label="Labels">
    {entries.map((entry, index) => <li key={entry.name}>
      <LabelRow entry={entry} open={index === openIndex} tabStop={index === Math.max(openIndex, 0)} countsKnown={countsKnown} onArrow={(event) => move(event, index)} {...actions} />
    </li>)}
  </ul>
}

type RowProps = Actions & {
  entry: LabelEntry
  open: boolean
  tabStop: boolean
  countsKnown: boolean
  onArrow: (event: KeyboardEvent) => void
}

function LabelRow({ entry, open, tabStop, countsKnown, canManage, onSelect, onEdit, onDelete, onShowPolicies, onArrow }: RowProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  // Edit and Delete move focus elsewhere, so the menu must not take it back.
  const returnFocus = useRef(true)
  const count = countsKnown ? entry.policies.length : undefined
  const hasMenu = canManage || Boolean(count)

  function handOff(action: (entry: LabelEntry) => void) {
    returnFocus.current = false
    setMenuOpen(false)
    action(entry)
  }

  function onKeyDown(event: KeyboardEvent) {
    if (canManage && event.key.toLowerCase() === 'e' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      onEdit(entry)
    } else onArrow(event)
  }

  const row = <button type="button" className="labels-row" data-label-row={entry.name} tabIndex={tabStop ? 0 : -1} aria-current={open ? 'true' : undefined} onClick={() => onSelect(entry, true)} onKeyDown={onKeyDown}>
    <LabelDot name={entry.name} color={entry.record?.color} />
    <span className="labels-row-name" title={entry.name}>{entry.name}</span>
    <span className="labels-row-count">
      {count === undefined ? '—' : count === 0 ? 'Unused' : <><span aria-hidden="true">{count}</span><span className="sr-only">{policyCountText(count)}</span></>}
    </span>
  </button>

  if (!hasMenu) return row
  return <ContextMenu open={menuOpen} onOpenChange={(next) => { if (next) returnFocus.current = true; setMenuOpen(next) }}>
    <ContextMenuTrigger render={row} />
    <ContextMenuContent finalFocus={() => returnFocus.current} onKeyDown={(event) => {
      if (canManage && event.key.toLowerCase() === 'e') {
        event.preventDefault()
        handOff(onEdit)
      }
    }}>
      {canManage && <ContextMenuItem onClick={() => handOff(onEdit)}><Pencil aria-hidden="true" />Edit<ContextMenuShortcut aria-hidden="true">E</ContextMenuShortcut></ContextMenuItem>}
      {Boolean(count) && <ContextMenuItem onClick={() => onShowPolicies(entry)}><ArrowUpRight aria-hidden="true" />Show in Policies</ContextMenuItem>}
      {canManage && <>
        <ContextMenuSeparator />
        <ContextMenuItem className="context-menu-danger" disabled={count === undefined} onClick={() => handOff(onDelete)}><Trash2 aria-hidden="true" />Delete label…</ContextMenuItem>
      </>}
    </ContextMenuContent>
  </ContextMenu>
}

export function LabelListSkeleton() {
  return <div className="labels-split" role="status" aria-label="Loading labels">
    <div className="labels-list">
      {[62, 48, 70, 40, 55, 66].map((width) => <div className="labels-row-skeleton" key={width}><Skeleton style={{ width: `${width}%` }} /></div>)}
    </div>
    <div className="labels-pane"><Skeleton className="h-6 w-52" /><Skeleton className="mt-4 h-4 w-72 max-w-full" /></div>
  </div>
}
