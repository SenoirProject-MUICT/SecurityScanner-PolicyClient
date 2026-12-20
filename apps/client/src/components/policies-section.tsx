import { useMemo, useState, type KeyboardEvent } from 'react'
import { useSearchParams } from 'react-router'
import { ArrowRight, ArrowUpRight, Check, Ellipsis, LayoutGrid, List, Pencil, Plus, Search, ShieldCheck, Tag, Trash2 } from 'lucide-react'
import { Command } from 'cmdk'
import { Popover } from '@base-ui/react/popover'
import { popupMotion } from '@/libs/popup-motion'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PolicyStatusBadge } from '@/components/policy-status-badge'
import { getPolicyLifecycle, type Policy } from '@/libs/policies'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { useLabels } from '@/libs/labels/hooks'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import { PolicyLabelDot } from '@/components/policy-label-badge'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from '@/components/ui/context-menu'
import { PolicyActionsSheet } from '@/components/policy-actions-sheet'
import { PolicySchedule } from '@/components/policy-schedule'
import { StateView } from '@/components/state-view/state-view'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Avatar } from '@/components/ui/avatar'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import './policies.css'

type CardLayout = 'grid' | 'list'
type DisplayView = 'list' | 'calendar'
const persistedListState = new Map<string, { pageIndex: number; layout: CardLayout }>()

function parsePageParam(value: string | null): number | null {
  if (!value) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed >= 1 ? parsed - 1 : null
}

function parseLayoutParam(value: string | null): CardLayout | null {
  return value === 'grid' || value === 'list' ? value : null
}

const PAGE_SIZE = 8
const NO_SUMMARY = 'A policy with no summary yet.'
const statusOptions = [
  { value: 'active', label: 'Active' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'pending', label: 'Pending approval' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'inactive', label: 'Inactive' },
  { value: 'draft', label: 'Draft' },
] as const

export function PoliciesSection({ policies, isLoading, loadError, onRetry, onOpenPolicy, onCreate, onOpenStarters, canCreate, canEdit, canDelete, onEdit, onDelete }: {
  policies: Policy[]
  isLoading: boolean
  loadError: string
  onRetry?: () => void
  onOpenPolicy: (policy: Policy) => void
  onCreate: () => void
  onOpenStarters?: () => void
  /** A reviewer never creates: no header button, no empty-state CTA. */
  canCreate: boolean
  canEdit: boolean
  canDelete: boolean
  onEdit: (policy: Policy) => void
  onDelete: (policy: Policy) => void
}) {
  const [searchParams, setSearchParams] = useSearchParams()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const isMobile = useIsMobile()
  const { labels } = useLabels()
  const query = searchParams.get('q') ?? ''
  const statusParam = searchParams.get('status')
  const { reviewEnabled } = useWorkspaceSettings()
  const availableStatuses = statusOptions.filter((option) => reviewEnabled || (option.value !== 'pending' && option.value !== 'rejected'))
  const selectedStatus: string = statusParam && statusOptions.some((option) => option.value === statusParam) && (reviewEnabled || (statusParam !== 'pending' && statusParam !== 'rejected')) ? statusParam : ''
  const selectedLabels = useMemo(() => searchParams.getAll('label'), [searchParams])
  const labelFilterText = selectedLabels.length === 0 ? 'All labels' : selectedLabels.length === 1 ? selectedLabels[0] : `${selectedLabels.length} labels selected`
  const saved = persistedListState.get(workspaceId)
  const [pageIndex, setPageIndexState] = useState(() => parsePageParam(searchParams.get('page')) ?? saved?.pageIndex ?? 0)
  const displayView: DisplayView = searchParams.get('view') === 'calendar' ? 'calendar' : 'list'
  const layout: CardLayout = parseLayoutParam(searchParams.get('view')) ?? saved?.layout ?? 'grid'
  const [labelPopoverOpen, setLabelPopoverOpen] = useState(false)
  const [labelQuery, setLabelQuery] = useState('')
  const [actionsPolicy, setActionsPolicy] = useState<Policy | null>(null)
  const filtered = useMemo(() => {
    const search = query.trim().toLocaleLowerCase()
    return policies.filter((policy) => {
      const matchesLabel = selectedLabels.length === 0 || selectedLabels.some((label) => policy.labels.includes(label))
      const matchesStatus = !selectedStatus || getPolicyLifecycle(policy) === selectedStatus
      const matchesSearch = !search || [policy.name, policy.description, ...policy.labels, policy.createdBy].join(' ').toLocaleLowerCase().includes(search)
      return matchesLabel && matchesStatus && matchesSearch
    })
  }, [policies, query, selectedLabels, selectedStatus])
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePageIndex = Math.min(pageIndex, pageCount - 1)
  const visible = filtered.slice(safePageIndex * PAGE_SIZE, (safePageIndex + 1) * PAGE_SIZE)

  function updatePage(nextPage: number, params = new URLSearchParams(searchParams)) {
    const clamped = Math.max(0, nextPage)
    setPageIndexState(clamped)
    if (workspaceId) persistedListState.set(workspaceId, { pageIndex: clamped, layout })
    if (clamped > 0) params.set('page', String(clamped + 1))
    else params.delete('page')
    setSearchParams(params, { replace: true })
  }
  function updateLayout(nextLayout: CardLayout) {
    if (workspaceId) persistedListState.set(workspaceId, { pageIndex: safePageIndex, layout: nextLayout })
    const next = new URLSearchParams(searchParams)
    if (nextLayout === 'list') next.set('view', 'list')
    else next.delete('view')
    setSearchParams(next, { replace: true })
  }
  function updateDisplayView(nextView: DisplayView) {
    const next = new URLSearchParams(searchParams)
    if (nextView === 'calendar') {
      if (workspaceId) persistedListState.set(workspaceId, { pageIndex: safePageIndex, layout })
      next.set('view', 'calendar')
    } else {
      const restored = persistedListState.get(workspaceId)?.layout ?? 'grid'
      if (restored === 'list') next.set('view', 'list')
      else next.delete('view')
    }
    setSearchParams(next, { replace: true })
  }
  function changeFilter(key: 'q' | 'status', value: string) {
    const next = new URLSearchParams(searchParams)
    if (value) next.set(key, value)
    else next.delete(key)
    updatePage(0, next)
  }
  function toggleLabel(label: string) {
    const next = new URLSearchParams(searchParams)
    const selected = next.getAll('label')
    next.delete('label')
    const updated = selected.includes(label) ? selected.filter((item) => item !== label) : [...selected, label]
    updated.forEach((item) => next.append('label', item))
    updatePage(0, next)
  }
  function clearLabelFilter() {
    const next = new URLSearchParams(searchParams)
    next.delete('label')
    updatePage(0, next)
  }
  function clearFilters() {
    const next = new URLSearchParams()
    if (layout === 'list') next.set('view', 'list')
    updatePage(0, next)
  }

  const isFiltered = Boolean(query || selectedLabels.length || selectedStatus)

  return <div className="policy-library">
    <header className="library-header">
      <div className="library-title"><h1>All policies</h1><span className="library-total">{isLoading || loadError ? '—' : filtered.length}{!isLoading && !loadError && <span className="sr-only"> {filtered.length === 1 ? 'policy' : 'policies'}</span>}</span></div>
      {/* Desktop keeps the sidebar's create action. On phones the sidebar is a closed drawer, so the header keeps a reachable action even once the library has policies. */}
      {!isLoading && !loadError && canCreate && (isMobile || policies.length === 0) && <Button className="primary-action library-new" onClick={onCreate}><Plus aria-hidden="true" /> New policy</Button>}
    </header>
    {loadError && policies.length > 0 && <div className="inline-alert" role="alert"><ShieldCheck size={16} /><span>Could not load your policies: {loadError}</span>{onRetry && <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>}</div>}
    <div className="library-toolbar-row">
      <ToggleGroup className="library-tabs" value={[selectedStatus || 'all']} onValueChange={(values) => { if (values[0]) changeFilter('status', values[0] === 'all' ? '' : values[0]) }} aria-label="Filter by status">
        <ToggleGroupItem value="all">All</ToggleGroupItem>
        {availableStatuses.map((option) => <ToggleGroupItem key={option.value} value={option.value}>{option.label}</ToggleGroupItem>)}
      </ToggleGroup>
      <label className="library-search"><Search aria-hidden="true" /><span className="sr-only">Filter this list</span><Input value={query} onChange={(event) => changeFilter('q', event.target.value)} placeholder="Filter this list" />{query && <button type="button" onClick={() => changeFilter('q', '')} aria-label="Clear filter text">×</button>}</label>
      <Popover.Root open={labelPopoverOpen} onOpenChange={(open) => { setLabelPopoverOpen(open); if (!open) setLabelQuery('') }}>
        <Popover.Trigger className={`library-icon-button ${selectedLabels.length ? 'is-filtered' : ''}`} aria-label={`Filter by label: ${labelFilterText}`} title={`Filter by label: ${labelFilterText}`}><Tag aria-hidden="true" />{selectedLabels.length > 0 && <span aria-hidden="true">{selectedLabels.length}</span>}</Popover.Trigger>
        <Popover.Portal><Popover.Positioner side="bottom" align="end" sideOffset={7} className="catalog-label-positioner"><Popover.Popup className={`catalog-label-popover ${popupMotion}`}><Command className="catalog-label-command" label="Filter policies by label" shouldFilter>
          <label className="catalog-label-search"><Search aria-hidden="true" /><Command.Input autoFocus value={labelQuery} onValueChange={setLabelQuery} placeholder="Search labels…" aria-label="Search labels" /></label>
          <ScrollArea className="catalog-label-options-area" viewportClassName="catalog-label-options-viewport"><Command.List className="catalog-label-options"><Command.Empty className="catalog-label-empty">{labels.length ? 'No labels match your search.' : 'No labels yet.'}</Command.Empty>
            <Command.Group heading="LABELS"><Command.Item value="[*]" keywords={['All labels']} onSelect={clearLabelFilter} className="catalog-label-option" aria-pressed={selectedLabels.length === 0}><span>All labels</span><span className="catalog-option-check">{selectedLabels.length === 0 && <Check aria-hidden="true" />}</span></Command.Item>{labels.map((label) => { const selected = selectedLabels.includes(label); return <Command.Item key={label} value={`[:]${label}`} keywords={[label]} onSelect={() => toggleLabel(label)} className="catalog-label-option" aria-pressed={selected}><span>{label}</span><span className="catalog-option-check">{selected && <Check aria-hidden="true" />}</span></Command.Item> })}</Command.Group>
          </Command.List></ScrollArea>
          <div className="catalog-label-footer"><span>{selectedLabels.length} selected</span><button type="button" disabled={!selectedLabels.length} onClick={clearLabelFilter}>Clear</button><div className="catalog-label-hint"><kbd>↑</kbd><kbd>↓</kbd> navigate <kbd>↵</kbd> toggle</div></div>
        </Command></Popover.Popup></Popover.Positioner></Popover.Portal>
      </Popover.Root>
      <div className="library-view-controls">
        <PolicyViewSwitch value={displayView} onChange={updateDisplayView} />
        {displayView === 'list' && <ToggleGroup className="library-views" value={[layout]} onValueChange={(values) => { if (values[0] === 'grid' || values[0] === 'list') updateLayout(values[0]) }} aria-label="Card layout">
          <ToggleGroupItem value="grid" aria-label="Grid view" title="Grid view"><LayoutGrid /></ToggleGroupItem>
          <ToggleGroupItem value="list" aria-label="List view" title="List view"><List /></ToggleGroupItem>
        </ToggleGroup>}
      </div>
    </div>
    {isLoading && displayView === 'list' ? <LoadingStatus className={layout === 'grid' ? 'library-grid' : 'library-list'} label="Loading policies">{[0, 1, 2, 3, 4, 5].map((index) => <Skeleton className={layout === 'grid' ? 'library-card-skeleton' : 'library-row-skeleton'} key={index} />)}</LoadingStatus>
      : loadError && !policies.length ? <StateView kind="error" size="page" title="We couldn’t load your policies" description={loadError || 'The server didn’t answer. Check your connection, then try again.'} action={onRetry ? { label: 'Try again', onClick: onRetry } : undefined} />
      : displayView === 'calendar' ? <PolicySchedule isLoading={isLoading} variant="page" policies={filtered} onViewPolicies={() => updateDisplayView('list')} />
      : visible.length ? layout === 'grid' ? <div className="library-grid">{visible.map((policy) => <PolicyCard policy={policy} onOpen={onOpenPolicy} canEdit={canEdit} canDelete={canDelete} isMobile={isMobile} onMore={setActionsPolicy} onEdit={onEdit} onDelete={onDelete} key={policy.id} />)}</div>
        : <div className="library-list">
          <div className="library-row library-row-head" aria-hidden="true"><span>Status</span><span>Policy</span><span className="library-labels">Labels</span><span>Created by</span><span className="library-date">Updated</span></div>
          {visible.map((policy) => <PolicyRow policy={policy} onOpen={onOpenPolicy} canEdit={canEdit} canDelete={canDelete} onEdit={onEdit} onDelete={onDelete} key={policy.id} />)}
        </div>
      : isFiltered
        ? <StateView kind="no-results" size="page" title={query ? `No policies match “${query}”` : 'No policies match these filters'} description="Try another search or filter, or clear the filters." action={{ label: 'Clear filters', onClick: clearFilters }} />
        : canCreate
          ? <StateView kind="empty" size="page" title="Write your first policy" description="A policy is a rule in plain words. Once it’s on, every pull request in this workspace is checked against it." action={{ label: 'New policy', icon: Plus, onClick: onCreate }} secondaryAction={onOpenStarters ? { label: 'Use a starter policy', onClick: onOpenStarters } : undefined} />
          : <StateView kind="empty" size="page" title="No policies yet" description="Security admins and the owner add policies. You’ll see them here as soon as they do." />}
    {displayView === 'list' && !isLoading && !loadError && filtered.length > PAGE_SIZE && <div className="pagination"><span>Showing {safePageIndex * PAGE_SIZE + 1}–{Math.min((safePageIndex + 1) * PAGE_SIZE, filtered.length)} of {filtered.length}</span><div><Button variant="outline" size="sm" focusableWhenDisabled disabled={safePageIndex === 0} onClick={() => updatePage(safePageIndex - 1)}>Previous</Button><span className="pagination-page">{safePageIndex + 1} / {pageCount}</span><Button variant="outline" size="sm" focusableWhenDisabled disabled={safePageIndex >= pageCount - 1} onClick={() => updatePage(safePageIndex + 1)}>Next <ArrowRight size={13} /></Button></div></div>}
    <PolicyActionsSheet policy={actionsPolicy} canEdit={canEdit} canDelete={canDelete} onOpenChange={(open) => { if (!open) setActionsPolicy(null) }} onEdit={onEdit} onDelete={onDelete} />
  </div>
}

const DISPLAY_VIEWS: { value: DisplayView; label: string }[] = [
  { value: 'list', label: 'List' },
  { value: 'calendar', label: 'Calendar' },
]

function PolicyViewSwitch({ value, onChange }: { value: DisplayView; onChange: (value: DisplayView) => void }) {
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % DISPLAY_VIEWS.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + DISPLAY_VIEWS.length) % DISPLAY_VIEWS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = DISPLAY_VIEWS.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    onChange(DISPLAY_VIEWS[nextIndex].value)
    event.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIndex]?.focus()
  }
  return <div className="library-view-switch" role="radiogroup" aria-label="Policy view">
    {DISPLAY_VIEWS.map((option, index) => <button key={option.value} type="button" role="radio" aria-checked={value === option.value} tabIndex={value === option.value ? 0 : -1} onClick={() => onChange(option.value)} onKeyDown={(event) => handleKeyDown(event, index)}>{option.label}</button>)}
  </div>
}

function PolicyCard({ policy, onOpen, canEdit, canDelete, isMobile, onMore, onEdit, onDelete }: {
  policy: Policy
  onOpen: (policy: Policy) => void
  canEdit: boolean
  canDelete: boolean
  isMobile: boolean
  onMore: (policy: Policy) => void
  onEdit: (policy: Policy) => void
  onDelete: (policy: Policy) => void
}) {
  const canManage = canEdit || canDelete
  const open = () => onOpen(policy)
  const body = <>
    <div className="library-card-head"><strong className="library-card-title" title={policy.name}>{policy.name}</strong>{!isMobile && <PolicyStatusBadge policy={policy} icon />}</div>
    <span className="library-card-description">{policy.description || NO_SUMMARY}</span>
    {isMobile ? <div className="library-card-meta"><PolicyStatusBadge policy={policy} icon /><PolicyLabels labels={policy.labels} limit={3} /></div> : <PolicyLabels labels={policy.labels} limit={3} />}
    <div className="library-card-footer"><Creator name={policy.createdBy} src={policy.createdByAvatarUrl} /><span className="library-date">Updated {formatDate(policy.updatedAt)}</span></div>
  </>
  const props = {
    className: isMobile ? 'library-card is-compact' : 'library-card',
    role: 'link' as const,
    tabIndex: 0,
    onClick: open,
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open() }
      if (canManage) openMenuFromKeyboard(event)
    },
  }
  const dots = canManage && <button type="button" className="library-card-more" aria-label={`More actions for ${policy.name}`} aria-haspopup="dialog" onClick={(event) => { event.stopPropagation(); onMore(policy) }} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation() }}><Ellipsis aria-hidden="true" /></button>
  if (isMobile) return <div className="library-card-wrap"><div {...props}>{body}</div>{dots}</div>
  if (!canManage) return <div {...props}>{body}</div>
  return <ContextMenu>
    <ContextMenuTrigger render={<div {...props}>{body}</div>} />
    <PolicyMenu policy={policy} canEdit={canEdit} canDelete={canDelete} onOpen={onOpen} onEdit={onEdit} onDelete={onDelete} />
  </ContextMenu>
}

function PolicyRow({ policy, onOpen, canEdit, canDelete, onEdit, onDelete }: {
  policy: Policy
  onOpen: (policy: Policy) => void
  canEdit: boolean
  canDelete: boolean
  onEdit: (policy: Policy) => void
  onDelete: (policy: Policy) => void
}) {
  const canManage = canEdit || canDelete
  const row = <button type="button" className="library-row" onClick={() => onOpen(policy)} onKeyDown={(event) => { if (canManage) openMenuFromKeyboard(event) }}>
    <PolicyStatusBadge policy={policy} icon />
    <span className="library-row-main"><strong title={policy.name}>{policy.name}</strong><small>{policy.description || NO_SUMMARY}</small></span>
    <PolicyLabels labels={policy.labels} limit={2} />
    <span className="library-row-creator"><span className="sr-only">Created by</span><Creator name={policy.createdBy} src={policy.createdByAvatarUrl} /></span>
    <span className="library-date"><span className="sr-only">Updated</span> {formatDate(policy.updatedAt)}</span>
  </button>
  if (!canManage) return row
  return <ContextMenu>
    <ContextMenuTrigger render={row} />
    <PolicyMenu policy={policy} canEdit={canEdit} canDelete={canDelete} onOpen={onOpen} onEdit={onEdit} onDelete={onDelete} />
  </ContextMenu>
}

function openMenuFromKeyboard<T extends HTMLElement>(event: KeyboardEvent<T>) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  event.preventDefault()
  const rect = event.currentTarget.getBoundingClientRect()
  event.currentTarget.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: rect.left + 24,
    clientY: rect.top + 24,
  }))
}

function PolicyMenu({ policy, canEdit, canDelete, onOpen, onEdit, onDelete }: {
  policy: Policy
  canEdit: boolean
  canDelete: boolean
  onOpen: (policy: Policy) => void
  onEdit: (policy: Policy) => void
  onDelete: (policy: Policy) => void
}) {
  return <ContextMenuContent onKeyDown={(event) => {
    if (canEdit && (event.key === 'e' || event.key === 'E')) { event.preventDefault(); onEdit(policy) }
    if (canDelete && event.key === 'Backspace') { event.preventDefault(); onDelete(policy) }
  }}>
    <ContextMenuItem onClick={() => onOpen(policy)}><ArrowUpRight aria-hidden="true" />Open</ContextMenuItem>
    {canEdit && <ContextMenuItem onClick={() => onEdit(policy)}><Pencil aria-hidden="true" />Edit<ContextMenuShortcut>E</ContextMenuShortcut></ContextMenuItem>}
    {canDelete && <ContextMenuSeparator />}
    {canDelete && <ContextMenuItem className="context-menu-danger" onClick={() => onDelete(policy)}><Trash2 aria-hidden="true" />Delete<ContextMenuShortcut>⌫</ContextMenuShortcut></ContextMenuItem>}
  </ContextMenuContent>
}

function Creator({ name, src }: { name: string; src?: string | null }) {
  const shown = name || 'Unknown member'
  return <span className="library-creator"><Avatar name={shown} src={src} size={24} /><span title={shown}>{shown}</span></span>
}

function PolicyLabels({ labels, limit }: { labels: string[]; limit: number }) {
  const hidden = labels.slice(limit)
  return <span className="library-labels">{labels.slice(0, limit).map((label) => <PolicyLabelDot label={label} key={label} />)}{hidden.length > 0 && <span className="library-more" title={hidden.join(', ')}>+{hidden.length}<span className="sr-only"> more labels: {hidden.join(', ')}</span></span>}</span>
}

/** "Dec 10" for this year; older dates keep their year. */
function formatDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'recently'
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year }).format(date)
}
