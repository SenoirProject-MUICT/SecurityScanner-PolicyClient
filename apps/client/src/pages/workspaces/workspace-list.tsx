import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDownUp, ArrowRight, ChevronDown, Ellipsis, LayoutGrid, List, LogOut, Settings2, UsersRound } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { BannerImage } from '@/components/banner-image'
import { compareNames, formatDateTimeNumeric, relativeTimeAuto } from '@/libs/format'
import { bannerIcon } from '@/libs/picture'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { canViewWorkspaceSettings, displayWorkspaceName, type WorkspaceOption, type WorkspaceRole } from '@/libs/workspaces'
import i18n from '@/libs/i18n'
import './workspaces.css'

type Props = {
  workspaces: WorkspaceOption[]
  /** The sidebar search text; it filters by name. */
  query: string
  onClearQuery: () => void
  isLoading?: boolean
  onOpen: (workspaceId: string) => void
  onOpenSettings: (workspaceId: string, section: 'general' | 'danger') => void
  leaveWorkspace: (workspaceId: string) => Promise<unknown>
  /** Actions for the empty views. */
  onCreate: () => void
  onJoin: () => void
}

type SortKey = 'recent' | 'name'
type Scope = 'all' | 'owned' | 'shared'
type View = 'grid' | 'list'
const SORT_STORAGE_KEY = 'zentra-workspaces-sort'
const VIEW_STORAGE_KEY = 'zentra-workspaces-view'
const scopes: Array<{ id: Scope; labelKey: 'workspaces.all' | 'workspaces.ownedByMe' | 'workspaces.sharedWithMe' }> = [
  { id: 'all', labelKey: 'workspaces.all' },
  { id: 'owned', labelKey: 'workspaces.ownedByMe' },
  { id: 'shared', labelKey: 'workspaces.sharedWithMe' },
]
const sortLabels: Record<SortKey, 'workspaces.sortRecent' | 'workspaces.sortName'> = { recent: 'workspaces.sortRecent', name: 'workspaces.sortName' }
const ROLE_KEYS = {
  owner: 'roles.owner',
  security_admin: 'roles.securityAdmin',
  reviewer: 'roles.reviewer',
} as const

function roleText(role: WorkspaceRole) {
  return i18n.t(ROLE_KEYS[role] ?? 'roles.member')
}

function memberCount(count: number | null) {
  if (count === null) return i18n.t('workspaces.membersUnavailable')
  return i18n.t(count === 1 ? 'shell.membersOne' : 'shell.membersMany', { count })
}

function policyCount(count: number | null) {
  if (count === null) return i18n.t('workspaces.policiesUnavailable')
  if (count === 0) return i18n.t('workspaces.noPolicies')
  return i18n.t(count === 1 ? 'workspaces.policyOne' : 'workspaces.policyMany', { count })
}

/** Everything about the signed-in person's workspaces: the list, its row actions and the leave confirmation. */
export function WorkspaceList({ workspaces, query, onClearQuery, isLoading = false, onOpen, onOpenSettings, leaveWorkspace, onCreate, onJoin }: Props) {
  const { t } = useTranslation()
  const isPhone = useIsMobile()
  const [sort, setSort] = useState<SortKey>(readSort)
  const [scope, setScope] = useState<Scope>('all')
  const [view, setView] = useState<View>(readView)
  const [phoneMenu, setPhoneMenu] = useState<WorkspaceOption | null>(null)
  const [leaving, setLeaving] = useState<WorkspaceOption | null>(null)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [leaveError, setLeaveError] = useState('')
  const [isLeaving, setIsLeaving] = useState(false)
  const leaveRef = useRef(false)

  const { rows, groups } = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const inScope = scope === 'all' ? workspaces : workspaces.filter((workspace) => (workspace.role === 'owner') === (scope === 'owned'))
    const matching = needle ? inScope.filter((workspace) => workspace.name.toLowerCase().includes(needle)) : inScope
    const sorted = [...matching].sort((a, b) => (sort === 'name' ? 0 : activityTime(b) - activityTime(a)) || compareNames(a.name, b.name))
    // Groups only help when there is something to tell apart: the All view with both kinds present.
    const owned = sorted.filter((workspace) => workspace.role === 'owner')
    const grouped = scope === 'all' && owned.length > 0 && owned.length < sorted.length
    return { rows: sorted, groups: grouped ? [{ id: 'owned', title: 'workspaces.groupOwned' as const, items: owned }, { id: 'shared', title: 'workspaces.groupShared' as const, items: sorted.filter((workspace) => workspace.role !== 'owner') }] : null }
  }, [workspaces, query, sort, scope])
  const firstBanner = (groups ? groups.flatMap((group) => group.items) : rows).find((workspace) => workspace.bannerUrl)?.id

  function changeSort(next: SortKey) {
    setSort(next)
    try { window.localStorage.setItem(SORT_STORAGE_KEY, next) } catch { /* the choice just is not remembered */ }
  }

  function changeView(next: View) {
    setView(next)
    try { window.localStorage.setItem(VIEW_STORAGE_KEY, next) } catch { /* the choice just is not remembered */ }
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
      toast.success(t('workspaces.leftToast', { name: displayWorkspaceName(leaving.name) }))
    } catch (cause) { setLeaveError(cause instanceof Error ? cause.message : t('workspaces.leaveError')) }
    finally { leaveRef.current = false; setIsLeaving(false) }
  }

  const actions = { onOpen, onOpenSettings, askToLeave }
  const listLabel = t('workspaces.yourWorkspaces')
  const metaLine = (workspace: WorkspaceOption) => [roleText(workspace.role), memberCount(workspace.memberCount), policyCount(workspace.policyCount)].join(' · ')
  if (isLoading) return <WorkspaceListSkeleton isPhone={isPhone} grid={view === 'grid'} />

  return <>
    <div className="wsl-toolbar">
      <div className="wsl-segment" role="group" aria-label={t('workspaces.showAria')}>
        {scopes.map(({ id, labelKey }) => <button key={id} type="button" aria-pressed={scope === id} className={scope === id ? 'is-active' : ''} onClick={() => setScope(id)}>{t(labelKey)}</button>)}
      </div>
      <div className="wsl-toolbar-end">
        <DropdownMenu>
          <DropdownMenuTrigger render={<button type="button" className="wsl-chip" aria-label={t('workspaces.sortAria', { label: t(sortLabels[sort]) })} />}><ArrowDownUp aria-hidden="true" />{t(sortLabels[sort])}<ChevronDown className="wsl-chip-caret" aria-hidden="true" /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="wsl-menu wsl-sort-menu">
            <DropdownMenuRadioGroup value={sort} onValueChange={(value) => changeSort(value as SortKey)}>
              {(Object.keys(sortLabels) as SortKey[]).map((key) => <DropdownMenuRadioItem key={key} value={key} closeOnClick>{t(sortLabels[key])}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {!isPhone && <div className="wsl-segment wsl-views" role="group" aria-label={t('workspaces.layoutAria')}>
          <button type="button" aria-pressed={view === 'grid'} aria-label={t('workspaces.gridView')} className={view === 'grid' ? 'is-active' : ''} onClick={() => changeView('grid')}><LayoutGrid aria-hidden="true" /></button>
          <button type="button" aria-pressed={view === 'list'} aria-label={t('workspaces.listView')} className={view === 'list' ? 'is-active' : ''} onClick={() => changeView('list')}><List aria-hidden="true" /></button>
        </div>}
      </div>
    </div>
    {rows.length === 0 ? <EmptyView query={query.trim()} scope={scope} onClearSearch={onClearQuery} onClearFilters={() => { onClearQuery(); setScope('all') }} onCreate={onCreate} onJoin={onJoin} />
      : isPhone ? <div role="group" aria-label={listLabel}>{(groups ?? [{ id: 'all', title: '', items: rows }]).map((group) => <Group key={group.id} group={groups && group.title ? { id: group.id, title: t(group.title), items: group.items } : null}><ul className="wsl-panel wsl-phone-list" {...listName(group.id, groups, listLabel)}>{group.items.map((workspace) => <PhoneRow key={workspace.id} workspace={workspace} onOpen={onOpen} onMore={() => setPhoneMenu(workspace)} />)}</ul></Group>)}</div>
      : view === 'grid' ? <div role="group" aria-label={listLabel}>{(groups ?? [{ id: 'all', title: '', items: rows }]).map((group) => <Group key={group.id} group={groups && group.title ? { id: group.id, title: t(group.title), items: group.items } : null}><ul className="wsl-grid" {...listName(group.id, groups, listLabel)}>{group.items.map((workspace) => <WorkspaceCard key={workspace.id} workspace={workspace} level={groups ? 3 : 2} priority={workspace.id === firstBanner} {...actions} />)}</ul></Group>)}</div>
      : <div className="wsl-panel"><table className="wsl-table">
        <caption className="sr-only">{listLabel}</caption>
        <thead><tr><th scope="col">{t('workspaces.tableWorkspace')}</th><th scope="col">{t('workspaces.tableRole')}</th><th scope="col" className="wsl-num">{t('workspaces.tableMembers')}</th><th scope="col" className="wsl-num wsl-col-policies">{t('workspaces.tablePolicies')}</th><th scope="col">{t('workspaces.tableLastActivity')}</th><th scope="col"><span className="sr-only">{t('workspaces.tableActions')}</span></th></tr></thead>
        {(groups ?? [{ id: 'all', title: '', items: rows }]).map((group) => <tbody key={group.id}>
          {groups && group.title && <tr><th scope="rowgroup" colSpan={6}>{t(group.title)}<span>{group.items.length}</span></th></tr>}
          {group.items.map((workspace) => <TableRow key={workspace.id} workspace={workspace} {...actions} />)}
        </tbody>)}
      </table></div>}

    <Sheet open={phoneMenu !== null} onOpenChange={(open) => { if (!open) setPhoneMenu(null) }}>
      <SheetContent side="bottom" className="wsl-sheet" showCloseButton={false}>
        {phoneMenu && <>
          <span className="wsl-sheet-grab" aria-hidden="true" data-sheet-grab="" />
          <SheetHeader className="wsl-sheet-header"><SheetTitle>{displayWorkspaceName(phoneMenu.name)}</SheetTitle><SheetDescription>{metaLine(phoneMenu)}</SheetDescription></SheetHeader>
          <div className="wsl-sheet-actions">
            <button type="button" className="wsl-sheet-item" onClick={() => { const id = phoneMenu.id; setPhoneMenu(null); onOpen(id) }}><ArrowRight aria-hidden="true" />{t('workspaces.openWorkspace')}</button>
            {canViewWorkspaceSettings(phoneMenu.role) && <button type="button" className="wsl-sheet-item" onClick={() => { const id = phoneMenu.id; setPhoneMenu(null); onOpenSettings(id, 'general') }}><Settings2 aria-hidden="true" />{t('workspaces.openSettings')}</button>}
            <hr />
            {phoneMenu.canLeave ? <button type="button" className="wsl-sheet-item is-danger" onClick={() => askToLeave(phoneMenu)}><LogOut aria-hidden="true" />{t('workspaces.leaveWorkspace')}</button> : <><button type="button" className="wsl-sheet-item" aria-disabled="true" aria-describedby={`wsl-reason-${phoneMenu.id}`}><LogOut aria-hidden="true" />{t('workspaces.leaveWorkspace')}</button><OwnerCannotLeave workspace={phoneMenu} onOpenSettings={(id) => { setPhoneMenu(null); onOpenSettings(id, 'danger') }} /></>}
          </div>
        </>}
      </SheetContent>
    </Sheet>

    <AlertDialog open={leaveOpen} onOpenChange={(open) => { if (!isLeaving) setLeaveOpen(open) }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{t('workspaces.leaveTitle', { name: leaving ? displayWorkspaceName(leaving.name) : '' })}</AlertDialogTitle><AlertDialogDescription>{t('workspaces.leaveDesc')}</AlertDialogDescription></AlertDialogHeader>
        {leaveError && <Alert variant="destructive"><AlertDescription>{leaveError}</AlertDescription></Alert>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isLeaving}>{t('actions.cancel')}</AlertDialogCancel>
          <Button type="button" variant="destructive" className="wsl-leave-confirm" disabled={isLeaving} onClick={() => void confirmLeave()}>{isLeaving ? t('workspaces.leaving') : t('workspaces.leaveWorkspace')}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

type RowActions = { onOpen: Props['onOpen']; onOpenSettings: Props['onOpenSettings']; askToLeave: (workspace: WorkspaceOption) => void }

function TableRow({ workspace, onOpen, onOpenSettings, askToLeave }: { workspace: WorkspaceOption } & RowActions) {
  const { t } = useTranslation()
  const name = displayWorkspaceName(workspace.name)
  return <tr className="wsl-row" onClick={(event) => { if (!(event.target as HTMLElement).closest('button, a, [role="menu"]')) onOpen(workspace.id) }}>
    <td><div className="wsl-name-cell">
      <Avatar name={workspace.name} src={bannerIcon(workspace)} shape="workspace" size={32} />
      <span className="wsl-name-block">
        <span className="wsl-name-line"><button type="button" className="wsl-name" title={name} onClick={() => onOpen(workspace.id)}>{name}</button>{workspace.isDefault && <span className="wsl-default">{t('workspaces.default')}</span>}</span>
        <span className="wsl-sub-policies">{policyCount(workspace.policyCount)}</span>
      </span>
    </div></td>
    <td className={workspace.role === 'owner' ? 'wsl-role-owner' : 'wsl-muted'}>{roleText(workspace.role)}</td>
    <td className="wsl-num">{workspace.memberCount === null ? <Unavailable /> : workspace.memberCount}</td>
    <td className="wsl-num wsl-col-policies">{workspace.policyCount === null ? <Unavailable /> : workspace.policyCount}</td>
    <td className="wsl-muted"><Activity at={workspace.lastActivityAt} known={workspace.memberCount !== null} /></td>
    <td className="wsl-actions-cell"><div className="wsl-actions">
      <Button type="button" variant="outline" className="wsl-open" aria-label={t('workspaces.openAria', { name })} onClick={() => onOpen(workspace.id)}>{t('workspaces.open')}<ArrowRight data-icon="inline-end" /></Button>
      <RowMenu workspace={workspace} onOpen={onOpen} onOpenSettings={onOpenSettings} askToLeave={askToLeave} />
    </div></td>
  </tr>
}

function RowMenu({ workspace, onOpen, onOpenSettings, askToLeave }: { workspace: WorkspaceOption } & RowActions) {
  const { t } = useTranslation()
  const name = displayWorkspaceName(workspace.name)
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" className="wsl-more" aria-label={t('workspaces.moreActions', { name })} />}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="wsl-menu">
      <DropdownMenuItem onClick={() => onOpen(workspace.id)}><ArrowRight aria-hidden="true" />{t('workspaces.openWorkspace')}</DropdownMenuItem>
      {canViewWorkspaceSettings(workspace.role) && <DropdownMenuItem onClick={() => onOpenSettings(workspace.id, 'general')}><Settings2 aria-hidden="true" />{t('workspaces.openSettings')}</DropdownMenuItem>}
      <DropdownMenuSeparator />
      {workspace.canLeave ? <DropdownMenuItem className="wsl-menu-danger" onClick={() => askToLeave(workspace)}><LogOut aria-hidden="true" />{t('workspaces.leaveWorkspace')}</DropdownMenuItem>
        : <><DropdownMenuItem disabled aria-describedby={`wsl-reason-${workspace.id}`}><LogOut aria-hidden="true" />{t('workspaces.leaveWorkspace')}</DropdownMenuItem><OwnerCannotLeave workspace={workspace} onOpenSettings={(id) => onOpenSettings(id, 'danger')} /></>}
    </DropdownMenuContent>
  </DropdownMenu>
}

/** A grid card: the banner (or initials), then name, ownership and counts. The name button covers the card so the whole card opens it. */
function WorkspaceCard({ workspace, level, priority, onOpen, onOpenSettings, askToLeave }: { workspace: WorkspaceOption; level: 2 | 3; priority: boolean } & RowActions) {
  const { t } = useTranslation()
  const name = displayWorkspaceName(workspace.name)
  const Title = level === 2 ? 'h2' : 'h3'
  return <li className="wsl-card">
    <div className="wsl-card-cover">
      <BannerImage name={workspace.name} src={workspace.bannerUrl} placeholder={workspace.bannerPlaceholder} priority={priority} />
      <div className="wsl-card-more"><RowMenu workspace={workspace} onOpen={onOpen} onOpenSettings={onOpenSettings} askToLeave={askToLeave} /></div>
    </div>
    <div className="wsl-card-body">
      <Title className="wsl-card-title"><button type="button" className="wsl-card-open" title={name} onClick={() => onOpen(workspace.id)}>{name}</button>{workspace.isDefault && <span className="wsl-default">{t('workspaces.default')}</span>}</Title>
      <Ownership workspace={workspace} />
      <p className="wsl-card-meta">{memberCount(workspace.memberCount)}<span aria-hidden="true">·</span>{policyCount(workspace.policyCount)}<span aria-hidden="true">·</span><Activity at={workspace.lastActivityAt} known={workspace.memberCount !== null} active /></p>
    </div>
  </li>
}

/** Who owns it: "Owner" in primary ink and semibold, or "Shared · Reviewer" muted. Position and weight, never a badge. */
function Ownership({ workspace }: { workspace: WorkspaceOption }) {
  const { t } = useTranslation()
  const owner = workspace.role === 'owner'
  return <p className="wsl-ownership" data-owner={owner || undefined}>{owner ? t('roles.owner') : t('workspaces.sharedRole', { role: roleText(workspace.role) })}</p>
}

/** The All view's two groups each get a heading and a count; without groups the list stands alone. */
function Group({ group, children }: { group: { id: string; title: string; items: WorkspaceOption[] } | null; children: React.ReactNode }) {
  if (!group) return <>{children}</>
  return <section className="wsl-group" aria-labelledby={`wsl-group-${group.id}`}><h2 id={`wsl-group-${group.id}`} className="wsl-group-title">{group.title}<span>{group.items.length}</span></h2>{children}</section>
}

const listName = (id: string, groups: unknown, label: string) => (groups ? { 'aria-labelledby': `wsl-group-${id}` } : { 'aria-label': label })

/** Plain text and one action; only a search or filter can empty this page (no workspaces at all shows the setup page). */
function EmptyView({ query, scope, onClearSearch, onClearFilters, onCreate, onJoin }: { query: string; scope: Scope; onClearSearch: () => void; onClearFilters: () => void; onCreate: () => void; onJoin: () => void }) {
  const { t } = useTranslation()
  if (query) return <div className="wsl-empty"><p>{t(scope === 'all' ? 'workspaces.emptyQuery' : 'workspaces.emptyQueryView', { query })}</p><Button type="button" variant="ghost" onClick={scope === 'all' ? onClearSearch : onClearFilters}>{scope === 'all' ? t('workspaces.clearSearch') : t('workspaces.clearFilters')}</Button></div>
  if (scope === 'owned') return <div className="wsl-empty"><p>{t('workspaces.emptyOwned')}</p><p className="wsl-empty-help">{t('workspaces.emptyOwnedHelp')}</p><Button type="button" variant="outline" onClick={onCreate}>{t('workspaces.create')}</Button></div>
  if (scope === 'shared') return <div className="wsl-empty"><p>{t('workspaces.emptyShared')}</p><p className="wsl-empty-help">{t('workspaces.emptySharedHelp')}</p><Button type="button" variant="outline" onClick={onJoin}>{t('workspaces.joinWithCode')}</Button></div>
  return <div className="wsl-empty"><p>{t('workspaces.emptyAll')}</p></div>
}

function PhoneRow({ workspace, onOpen, onMore }: { workspace: WorkspaceOption; onOpen: Props['onOpen']; onMore: () => void }) {
  const { t } = useTranslation()
  const name = displayWorkspaceName(workspace.name)
  return <li className="wsl-phone-row" aria-label={name}>
    <button type="button" className="wsl-phone-main" onClick={() => onOpen(workspace.id)}>
      <Avatar name={workspace.name} src={bannerIcon(workspace)} shape="workspace" size={40} />
      <span className="wsl-phone-text">
        <span className="wsl-phone-name"><span className="wsl-phone-title">{name}</span>{workspace.isDefault && <span className="wsl-default">{t('workspaces.default')}</span>}</span>
        <span className="wsl-phone-meta"><span className="wsl-ownership" data-owner={workspace.role === 'owner' || undefined}>{workspace.role === 'owner' ? t('roles.owner') : t('workspaces.sharedRole', { role: roleText(workspace.role) })}</span> · {memberCount(workspace.memberCount)} · {policyCount(workspace.policyCount)}</span>
        <span className="wsl-phone-meta"><Activity at={workspace.lastActivityAt} known={workspace.memberCount !== null} active /></span>
      </span>
    </button>
    <Button type="button" variant="ghost" size="icon" className="wsl-more" aria-label={t('workspaces.moreActions', { name })} aria-haspopup="dialog" onClick={onMore}><Ellipsis aria-hidden="true" /></Button>
  </li>
}

/** Owner only: the reason is always visible, with the way out. The server refuses it too. */
function OwnerCannotLeave({ workspace, onOpenSettings }: { workspace: WorkspaceOption; onOpenSettings: (workspaceId: string) => void }) {
  const { t } = useTranslation()
  return <div className="wsl-reason" id={`wsl-reason-${workspace.id}`}>
    <p>{t('workspaces.ownerCannotLeave')}</p>
    <button type="button" onClick={() => onOpenSettings(workspace.id)}><UsersRound aria-hidden="true" />{t('workspaces.transferOwnership')}</button>
  </div>
}

function Unavailable() {
  const { t } = useTranslation()
  return <span title={t('workspaces.notAvailable')} aria-label={t('workspaces.notAvailable')}>—</span>
}

function Activity({ at, known, active = false }: { at: string | null; known: boolean; active?: boolean }) {
  const { t } = useTranslation()
  if (!known) return <Unavailable />
  if (!at) return <>{t('workspaces.noActivity')}</>
  const date = new Date(at)
  return <time dateTime={at} title={formatDateTimeNumeric(date)}>{active ? t('workspaces.activePrefix') : ''}{relativeTimeAuto(date)}</time>
}

function WorkspaceListSkeleton({ isPhone, grid }: { isPhone: boolean; grid: boolean }) {
  const { t } = useTranslation()
  const label = t('workspaces.loadingAria')
  if (grid && !isPhone) return <div role="status" aria-label={label}><Skeleton className="wsl-sk-heading" /><div className="wsl-grid wsl-skeleton">{[0, 1, 2].map((card) => <div className="wsl-card" key={card}><Skeleton className="wsl-sk-cover" /><div className="wsl-card-body"><Skeleton className="wsl-sk-name" /><Skeleton className="wsl-sk-meta" /></div></div>)}</div></div>
  return <div className="wsl-panel wsl-skeleton" role="status" aria-label={label}>
    {[0, 1, 2].map((row) => <div className="wsl-skeleton-row" key={row}><Skeleton className="wsl-sk-thumb" /><span className="wsl-sk-lines"><Skeleton className="wsl-sk-name" />{isPhone && <Skeleton className="wsl-sk-meta" />}</span>{!isPhone && <><Skeleton className="wsl-sk-short" /><Skeleton className="wsl-sk-tiny" /><Skeleton className="wsl-sk-tiny" /><Skeleton className="wsl-sk-short" /></>}</div>)}
  </div>
}

function activityTime(workspace: WorkspaceOption) {
  const time = workspace.lastActivityAt ? Date.parse(workspace.lastActivityAt) : Number.NaN
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time
}

function readView(): View {
  try { return window.localStorage.getItem(VIEW_STORAGE_KEY) === 'list' ? 'list' : 'grid' } catch { return 'grid' }
}

function readSort(): SortKey {
  try { return window.localStorage.getItem(SORT_STORAGE_KEY) === 'name' ? 'name' : 'recent' } catch { return 'recent' }
}
