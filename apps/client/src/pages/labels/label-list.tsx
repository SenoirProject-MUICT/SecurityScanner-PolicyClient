import { useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, Merge, Pencil, Trash2 } from 'lucide-react'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { LabelDot } from '@/components/label-dot'
import { labelKey, policyCountText, type LabelEntry } from './types'

type Actions = {
  canManage: boolean
  /** `reveal` brings the open label into view; arrow keys leave the list where it is. */
  onSelect: (entry: LabelEntry, reveal?: boolean) => void
  onEdit: (entry: LabelEntry) => void
  onDelete: (entry: LabelEntry) => void
  /** Missing when there is no other label. */
  onMerge?: (entry: LabelEntry) => void
  onShowPolicies: (entry: LabelEntry) => void
}

type Props = Actions & {
  entries: LabelEntry[]
  /** The label open beside the list, if one is. */
  openKey?: string
  countsKnown: boolean
  /** On a narrow page a row also says what the label is for. */
  narrow: boolean
}

/** The labels, as one Tab stop: Up and Down open the label above or below. */
export function LabelList({ entries, openKey, countsKnown, narrow, ...actions }: Props) {
  const { t } = useTranslation('policies')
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

  return <ul ref={list} className="labels-list" aria-label={t('labels.title')}>
    {entries.map((entry, index) => <li key={entry.name}>
      <LabelRow entry={entry} open={index === openIndex} tabStop={index === Math.max(openIndex, 0)} countsKnown={countsKnown} narrow={narrow} onArrow={(event) => move(event, index)} {...actions} />
    </li>)}
  </ul>
}

type RowProps = Actions & {
  entry: LabelEntry
  open: boolean
  tabStop: boolean
  countsKnown: boolean
  narrow: boolean
  onArrow: (event: KeyboardEvent) => void
}

function LabelRow({ entry, open, tabStop, countsKnown, narrow, canManage, onSelect, onEdit, onDelete, onMerge, onShowPolicies, onArrow }: RowProps) {
  const { t, i18n } = useTranslation('policies')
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
    <span className="labels-row-text">
      <span className="labels-row-name" title={entry.name}>{entry.name}</span>
      {narrow && entry.record?.description && <span className="labels-row-description">{entry.record.description}</span>}
    </span>
    <span className="labels-row-count">
      {count === undefined ? '—' : count === 0 ? t('labels.list.unused') : <><span aria-hidden="true">{count}</span><span className="sr-only">{policyCountText(count, i18n.language)}</span></>}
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
      {canManage && <ContextMenuItem onClick={() => handOff(onEdit)}><Pencil aria-hidden="true" />{t('labels.common.edit')}<ContextMenuShortcut aria-hidden="true">E</ContextMenuShortcut></ContextMenuItem>}
      {canManage && onMerge && <ContextMenuItem disabled={count === undefined} onClick={() => handOff(onMerge)}><Merge aria-hidden="true" />{t('labels.common.mergeInto')}</ContextMenuItem>}
      {Boolean(count) && <ContextMenuItem onClick={() => onShowPolicies(entry)}><ArrowUpRight aria-hidden="true" />{t('labels.common.showInPolicies')}</ContextMenuItem>}
      {canManage && <>
        <ContextMenuSeparator />
        <ContextMenuItem className="context-menu-danger" disabled={count === undefined} onClick={() => handOff(onDelete)}><Trash2 aria-hidden="true" />{t('labels.common.deleteLabelEllipsis')}</ContextMenuItem>
      </>}
    </ContextMenuContent>
  </ContextMenu>
}

/** Grey shapes in the form of the page. */
export function LabelListSkeleton({ narrow }: { narrow: boolean }) {
  const { t } = useTranslation('policies')
  return <div role="status" aria-label={t('labels.list.loading')}>
    <div className="library-toolbar labels-toolbar-skeleton">
      <Skeleton className="h-4 w-36" />
      <Skeleton className={narrow ? 'h-11 w-full rounded-full' : 'h-8 w-72 rounded-full'} />
    </div>
    <div className="labels-split">
      <div className="labels-list">
        {[62, 48, 70, 40, 55, 66, 44, 58].map((width) => <div className="labels-row-skeleton" key={width}><Skeleton style={{ width: `${width}%` }} /></div>)}
      </div>
      {!narrow && <div className="labels-pane">
        <Skeleton className="h-6 w-52" /><Skeleton className="mt-4 h-4 w-3/4" /><Skeleton className="mt-3 h-3 w-2/5" />
        <div className="labels-policies-loading">{[64, 52, 70, 48].map((width) => <Skeleton className="h-4" key={width} style={{ width: `${width}%` }} />)}</div>
      </div>}
    </div>
  </div>
}
