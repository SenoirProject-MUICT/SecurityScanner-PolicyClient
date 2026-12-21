import { useRef, useState, type MouseEvent } from 'react'
import { ArrowUpRight, Ellipsis, FileText, Pencil, Trash2 } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Avatar } from '@/components/ui/avatar'
import { labelTone } from '@/libs/labels/tone'

type Props = {
  name: string
  createdBy?: string
  createdByAvatarUrl?: string | null
  /** `undefined` while the policies that decide it are not known. */
  count?: number
  canManage: boolean
  onRename: () => void
  onRemove: () => void
  onBrowse: () => void
}

const countText = (count: number) => `${count} ${count === 1 ? 'policy' : 'policies'}`

export function LabelRow({ name, createdBy, createdByAvatarUrl, count, canManage, onRename, onRemove, onBrowse }: Props) {
  const [open, setOpen] = useState(false)
  // Rename and Remove move focus elsewhere, so the menu must not take it back.
  const returnFocus = useRef(true)
  const hasMenu = canManage || Boolean(count)

  function changeOpen(next: boolean) {
    if (next) returnFocus.current = true
    setOpen(next)
  }

  function openFromRow(event: MouseEvent) {
    if (!hasMenu) return
    event.preventDefault()
    changeOpen(true)
  }

  function handOff(action: () => void) {
    returnFocus.current = false
    action()
  }

  const chip = <span className="labels-chip"><span className="labels-dot" style={{ background: `var(--label-${labelTone(name)}-text)` }} aria-hidden="true" /><span>{name}</span></span>

  return <div className="labels-row" role="row" data-open={open || undefined} onContextMenu={openFromRow}>
    <div className="labels-cell labels-cell-name" role="cell">
      {canManage
        ? <button type="button" className="labels-name" data-label-name={name} aria-label={`Rename ${name}`} title={name} onClick={onRename}>{chip}</button>
        : <span className="labels-name" data-label-name={name} title={name} tabIndex={-1}>{chip}</span>}
    </div>
    <div className="labels-cell labels-cell-count" role="cell">
      {count === undefined ? <span className="labels-muted">—</span>
        : count === 0 ? <span className="labels-muted">No policies</span>
          : <button type="button" className="labels-count" aria-label={`${countText(count)} labelled ${name}`} onClick={onBrowse}>{countText(count)}<ArrowUpRight aria-hidden="true" /></button>}
    </div>
    <div className="labels-cell labels-cell-creator" role="cell">
      {createdBy
        ? <><Avatar name={createdBy} src={createdByAvatarUrl} size={24} /><span className="labels-truncate" title={createdBy}>{createdBy}</span></>
        : <span className="labels-muted">Added on a policy</span>}
    </div>
    <div className="labels-cell labels-cell-menu" role="cell">
      {hasMenu && <DropdownMenu open={open} onOpenChange={changeOpen}>
        <DropdownMenuTrigger className="labels-more" aria-label={`Actions for ${name}`}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52" finalFocus={() => returnFocus.current}>
          {canManage && <DropdownMenuItem onClick={() => handOff(onRename)}><Pencil aria-hidden="true" />Rename</DropdownMenuItem>}
          {Boolean(count) && <DropdownMenuItem onClick={onBrowse}><FileText aria-hidden="true" />View {countText(count!)}</DropdownMenuItem>}
          {canManage && <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive data-highlighted:text-destructive [&_svg]:text-destructive" disabled={count === undefined} onClick={() => handOff(onRemove)}><Trash2 aria-hidden="true" />Remove label…</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>
  </div>
}
