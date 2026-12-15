import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Ellipsis, LogOut, Settings2, UsersRound } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { canViewWorkspaceSettings, roleLabels, type WorkspaceOption } from '@/libs/workspaces'
import './workspaces.css'

type Props = {
  workspaces: WorkspaceOption[]
  isLoading?: boolean
  onOpen: (workspaceId: string) => void
  onOpenSettings: (workspaceId: string, section: 'general' | 'danger') => void
  leaveWorkspace: (workspaceId: string) => Promise<unknown>
}

type SortKey = 'recent' | 'name'
const SORT_STORAGE_KEY = 'zentra-workspaces-sort'
const FILTER_THRESHOLD = 6

/** Everything about the signed-in person's workspaces: the list, its row actions and the leave confirmation. */
export function WorkspaceList({ workspaces, isLoading = false, onOpen, onOpenSettings, leaveWorkspace }: Props) {
  const isPhone = useIsMobile()
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortKey>(readSort)
  const [phoneMenu, setPhoneMenu] = useState<WorkspaceOption | null>(null)
  const [leaving, setLeaving] = useState<WorkspaceOption | null>(null)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [leaveError, setLeaveError] = useState('')
  const [isLeaving, setIsLeaving] = useState(false)
  const leaveRef = useRef(false)
  const filterRef = useRef<HTMLInputElement>(null)
  const showControls = workspaces.length > FILTER_THRESHOLD

  useEffect(() => {
    function focusFilter(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (event.key !== '/' || !filterRef.current || target?.closest('input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      filterRef.current.focus()
    }
    document.addEventListener('keydown', focusFilter)
    return () => document.removeEventListener('keydown', focusFilter)
  }, [])

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const matching = needle ? workspaces.filter((workspace) => workspace.name.toLowerCase().includes(needle)) : workspaces
    return [...matching].sort((a, b) => (sort === 'name' ? 0 : activityTime(b) - activityTime(a)) || a.name.localeCompare(b.name))
  }, [workspaces, query, sort])

  function changeSort(next: SortKey) {
    setSort(next)
    try { window.localStorage.setItem(SORT_STORAGE_KEY, next) } catch { /* the choice just is not remembered */ }
  }

  function askToLeave(workspace: WorkspaceOption) {
    setPhoneMenu(null)
    setLeaveError('')
    setLeaving(workspace)
    setLeaveOpen(true)
  }

  async function confirmLeave() {
    if (!leaving || leaveRef.current) return
    leaveRef.current = true
    setIsLeaving(true)
    setLeaveError('')
    try {
      await leaveWorkspace(leaving.id)
      setLeaveOpen(false)
      toast.success(`You left ${leaving.name}`)
    } catch (cause) { setLeaveError(cause instanceof Error ? cause.message : 'Could not leave the workspace. Try again.') }
    finally { leaveRef.current = false; setIsLeaving(false) }
  }

  const actions = { onOpen, onOpenSettings, askToLeave }
  if (isLoading) return <WorkspaceListSkeleton isPhone={isPhone} />

  return <>
    {showControls && <div className="wsl-controls">
      <label className="wsl-filter"><span className="sr-only">Filter workspaces</span><Input ref={filterRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter workspaces" /><kbd aria-hidden="true">/</kbd></label>
      <label className="wsl-sort"><span>Sort</span><select value={sort} onChange={(event) => changeSort(event.target.value as SortKey)}><option value="recent">Recent activity</option><option value="name">Name</option></select></label>
    </div>}
    {rows.length === 0 ? <div className="wsl-panel wsl-no-match"><p>No workspaces match “{query.trim()}”.</p><Button type="button" variant="ghost" onClick={() => setQuery('')}>Clear filter</Button></div>
      : isPhone ? <ul className="wsl-panel wsl-phone-list" aria-label="Your workspaces">{rows.map((workspace) => <PhoneRow key={workspace.id} workspace={workspace} onOpen={onOpen} onMore={() => setPhoneMenu(workspace)} />)}</ul>
      : <div className="wsl-panel"><table className="wsl-table">
        <caption className="sr-only">Your workspaces</caption>
        <thead><tr><th scope="col">Workspace</th><th scope="col">Your role</th><th scope="col" className="wsl-num">Members</th><th scope="col" className="wsl-num wsl-col-policies">Policies</th><th scope="col">Last activity</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{rows.map((workspace) => <TableRow key={workspace.id} workspace={workspace} {...actions} />)}</tbody>
      </table></div>}

    <Sheet open={phoneMenu !== null} onOpenChange={(open) => { if (!open) setPhoneMenu(null) }}>
      <SheetContent side="bottom" className="wsl-sheet" showCloseButton={false}>
        {phoneMenu && <>
          <span className="wsl-sheet-grab" aria-hidden="true" />
          <SheetHeader className="wsl-sheet-header"><SheetTitle>{phoneMenu.name}</SheetTitle><SheetDescription>{metaLine(phoneMenu)}</SheetDescription></SheetHeader>
          <div className="wsl-sheet-actions">
            <button type="button" className="wsl-sheet-item" onClick={() => { const id = phoneMenu.id; setPhoneMenu(null); onOpen(id) }}><ArrowRight aria-hidden="true" />Open workspace</button>
            {canViewWorkspaceSettings(phoneMenu.role) && <button type="button" className="wsl-sheet-item" onClick={() => { const id = phoneMenu.id; setPhoneMenu(null); onOpenSettings(id, 'general') }}><Settings2 aria-hidden="true" />Open settings</button>}
            <hr />
            {phoneMenu.canLeave ? <button type="button" className="wsl-sheet-item is-danger" onClick={() => askToLeave(phoneMenu)}><LogOut aria-hidden="true" />Leave workspace</button> : <><button type="button" className="wsl-sheet-item" aria-disabled="true" aria-describedby={`wsl-reason-${phoneMenu.id}`}><LogOut aria-hidden="true" />Leave workspace</button><OwnerCannotLeave workspace={phoneMenu} onOpenSettings={(id) => { setPhoneMenu(null); onOpenSettings(id, 'danger') }} /></>}
          </div>
        </>}
      </SheetContent>
    </Sheet>

    <AlertDialog open={leaveOpen} onOpenChange={(open) => { if (!isLeaving) setLeaveOpen(open) }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Leave {leaving?.name}?</AlertDialogTitle><AlertDialogDescription>You’ll lose access to its policies and reviews. The workspace owner can invite you back.</AlertDialogDescription></AlertDialogHeader>
        {leaveError && <Alert variant="destructive"><AlertDescription>{leaveError}</AlertDescription></Alert>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isLeaving}>Cancel</AlertDialogCancel>
          <Button type="button" variant="destructive" className="wsl-leave-confirm" disabled={isLeaving} onClick={() => void confirmLeave()}>{isLeaving ? 'Leaving…' : 'Leave workspace'}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

type RowActions = { onOpen: Props['onOpen']; onOpenSettings: Props['onOpenSettings']; askToLeave: (workspace: WorkspaceOption) => void }

function TableRow({ workspace, onOpen, onOpenSettings, askToLeave }: { workspace: WorkspaceOption } & RowActions) {
  const policies = countLabel(workspace.policyCount, 'policy', 'policies')
  return <tr className="wsl-row" onClick={(event) => { if (!(event.target as HTMLElement).closest('button, a, [role="menu"]')) onOpen(workspace.id) }}>
    <td><div className="wsl-name-cell">
      <Avatar name={workspace.name} src={workspace.bannerUrl} shape="workspace" size={32} />
      <span className="wsl-name-block">
        <span className="wsl-name-line"><button type="button" className="wsl-name" title={workspace.name} onClick={() => onOpen(workspace.id)}>{workspace.name}</button>{workspace.isDefault && <span className="wsl-default">Default</span>}</span>
        <span className="wsl-sub-policies">{policies}</span>
      </span>
    </div></td>
    <td className="wsl-muted">{roleLabels[workspace.role]}</td>
    <td className="wsl-num">{workspace.memberCount ?? <Unavailable />}</td>
    <td className="wsl-num wsl-col-policies">{workspace.policyCount ?? <Unavailable />}</td>
    <td className="wsl-muted"><Activity at={workspace.lastActivityAt} known={workspace.memberCount !== null} /></td>
    <td className="wsl-actions-cell"><div className="wsl-actions">
      <Button type="button" variant="outline" className="wsl-open" aria-label={`Open ${workspace.name}`} onClick={() => onOpen(workspace.id)}>Open<ArrowRight data-icon="inline-end" /></Button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" className="wsl-more" aria-label={`More actions for ${workspace.name}`} />}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="wsl-menu">
          <DropdownMenuItem onClick={() => onOpen(workspace.id)}><ArrowRight aria-hidden="true" />Open workspace</DropdownMenuItem>
          {canViewWorkspaceSettings(workspace.role) && <DropdownMenuItem onClick={() => onOpenSettings(workspace.id, 'general')}><Settings2 aria-hidden="true" />Open settings</DropdownMenuItem>}
          <DropdownMenuSeparator />
          {workspace.canLeave ? <DropdownMenuItem className="wsl-menu-danger" onClick={() => askToLeave(workspace)}><LogOut aria-hidden="true" />Leave workspace</DropdownMenuItem>
            : <><DropdownMenuItem disabled aria-describedby={`wsl-reason-${workspace.id}`}><LogOut aria-hidden="true" />Leave workspace</DropdownMenuItem><OwnerCannotLeave workspace={workspace} onOpenSettings={(id) => onOpenSettings(id, 'danger')} /></>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div></td>
  </tr>
}

function PhoneRow({ workspace, onOpen, onMore }: { workspace: WorkspaceOption; onOpen: Props['onOpen']; onMore: () => void }) {
  return <li className="wsl-phone-row" aria-label={workspace.name}>
    <button type="button" className="wsl-phone-main" onClick={() => onOpen(workspace.id)}>
      <Avatar name={workspace.name} src={workspace.bannerUrl} shape="workspace" size={40} />
      <span className="wsl-phone-text">
        <span className="wsl-phone-name"><span className="wsl-phone-title">{workspace.name}</span>{workspace.isDefault && <span className="wsl-default">Default</span>}</span>
        <span className="wsl-phone-meta">{metaLine(workspace)}</span>
        <span className="wsl-phone-meta"><Activity at={workspace.lastActivityAt} known={workspace.memberCount !== null} prefix="Active " /></span>
      </span>
    </button>
    <Button type="button" variant="ghost" size="icon" className="wsl-more" aria-label={`More actions for ${workspace.name}`} aria-haspopup="dialog" onClick={onMore}><Ellipsis aria-hidden="true" /></Button>
  </li>
}

/** Owner only: the reason is always visible, with the way out. The server refuses it too. */
function OwnerCannotLeave({ workspace, onOpenSettings }: { workspace: WorkspaceOption; onOpenSettings: (workspaceId: string) => void }) {
  return <div className="wsl-reason" id={`wsl-reason-${workspace.id}`}>
    <p>You own this workspace, so you can’t leave it. Transfer ownership to a security admin first.</p>
    <button type="button" onClick={() => onOpenSettings(workspace.id)}><UsersRound aria-hidden="true" />Transfer ownership</button>
  </div>
}

function Unavailable() { return <span title="Not available right now" aria-label="Not available right now">—</span> }

function Activity({ at, known, prefix = '' }: { at: string | null; known: boolean; prefix?: string }) {
  if (!known) return <Unavailable />
  if (!at) return <>No activity yet</>
  const date = new Date(at)
  return <time dateTime={at} title={date.toLocaleString()}>{prefix}{formatActivity(date)}</time>
}

function WorkspaceListSkeleton({ isPhone }: { isPhone: boolean }) {
  return <div className="wsl-panel wsl-skeleton" role="status" aria-label="Loading your workspaces">
    {[0, 1, 2].map((row) => <div className="wsl-skeleton-row" key={row}><Skeleton className="wsl-sk-thumb" /><span className="wsl-sk-lines"><Skeleton className="wsl-sk-name" />{isPhone && <Skeleton className="wsl-sk-meta" />}</span>{!isPhone && <><Skeleton className="wsl-sk-short" /><Skeleton className="wsl-sk-tiny" /><Skeleton className="wsl-sk-tiny" /><Skeleton className="wsl-sk-short" /></>}</div>)}
  </div>
}

function metaLine(workspace: WorkspaceOption) {
  return [roleLabels[workspace.role], countLabel(workspace.memberCount, 'member', 'members'), countLabel(workspace.policyCount, 'policy', 'policies')].join(' · ')
}

function countLabel(count: number | null, one: string, many: string) {
  if (count === null) return `${many} unavailable`
  if (count === 0) return many === 'policies' ? 'No policies' : `0 ${many}`
  return `${count} ${count === 1 ? one : many}`
}

function activityTime(workspace: WorkspaceOption) {
  const time = workspace.lastActivityAt ? Date.parse(workspace.lastActivityAt) : Number.NaN
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time
}

function readSort(): SortKey {
  try { return window.localStorage.getItem(SORT_STORAGE_KEY) === 'name' ? 'name' : 'recent' } catch { return 'recent' }
}

/** "2 hours ago" and "Yesterday" up to six days, then "Mar 3", then "Mar 3, 2025" for another year. */
function formatActivity(date: Date, now = new Date()) {
  const seconds = (date.getTime() - now.getTime()) / 1000
  const days = Math.floor(-seconds / 86400)
  const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (-seconds < 60) return 'Just now'
  if (-seconds < 3600) return relative.format(Math.round(seconds / 60), 'minute')
  if (-seconds < 86400) return relative.format(Math.round(seconds / 3600), 'hour')
  if (days < 7) return relative.format(-days, 'day')
  const sameYear = date.getFullYear() === now.getFullYear()
  return date.toLocaleDateString('en', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}
