import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { CircleHelp, Ellipsis, Link2, Pencil, Send, Check, Trash2, Upload, Fingerprint, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Switch } from '@/components/ui/switch'
import { PolicyStatusBadge } from '@/components/policy-status-badge'
import { PolicyLabelBadge } from '@/components/policy-label-badge'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { formatAppliesWhen, formatDay, formatRelative, type PolicyStatusView } from '@/libs/policies/status-view'
import { getPolicyLifecycle, policyLifecycleLabels, type Policy } from '@/libs/policies'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import './policy-detail.css'

const MAX_LABELS = 12

export type PolicyStatusBarProps = Pick<PolicyDetailProps, 'policy' | 'view' | 'offline' | 'isStatusUpdating' | 'isBusy' | 'announcement' | 'onEdit' | 'onToggle' | 'onPublish' | 'onSubmit' | 'onApprove' | 'onReject' | 'onRetrySettings'>
export type PolicyDetailProps = {
  policy: Policy
  policies: Policy[]
  view: PolicyStatusView
  history: ReactNode
  canEdit: boolean
  canDelete: boolean
  offline: boolean
  isStatusUpdating: boolean
  isBusy: boolean
  announcement: string
  onEdit: () => void
  onDelete: () => void
  onToggle: (checked: boolean) => void
  onPublish: () => void
  onSubmit: () => void
  onApprove: () => void
  onReject: () => void
  onRetrySettings: () => void
  onCopy: (kind: 'link' | 'id') => void
}

export function PolicyDetail(props: PolicyDetailProps) {
  const { policy, policies, history, canEdit, canDelete, offline } = props
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const shared = (candidate: Policy) => candidate.labels.filter((label) => policy.labels.some((tag) => tag.toLocaleLowerCase() === label.toLocaleLowerCase()))
  const related = policies.filter((candidate) => candidate.id !== policy.id && shared(candidate).length > 0)
  const firstShared = shared(related[0] ?? policy)[0] ?? policy.labels[0]
  return <div className="policy-page">
    {offline && <div className="policy-offline" role="status"><WifiOff aria-hidden="true" />You’re offline. This is the last version we loaded. Changes are paused until you reconnect.</div>}
    <header className="policy-head">
      <div className="policy-head-main">
        <h1>{policy.name}</h1>
        <p className="policy-meta">
          <PolicyStatusBadge policy={policy} icon />
          <span aria-hidden="true">·</span><span className="policy-meta-version">Version <b>{policy.version}</b></span>
          <span aria-hidden="true" className="policy-meta-wide">·</span><span className="policy-meta-wide">Created by {policy.createdBy}</span>
          <span aria-hidden="true">·</span><span>Updated <time dateTime={policy.updatedAt} title={formatDay(policy.updatedAt)}>{formatRelative(policy.updatedAt)}</time></span>
        </p>
      </div>
      <div className="policy-head-actions">
        {canEdit && <Button variant="outline" className="policy-edit" disabled={offline} onClick={props.onEdit}><Pencil data-icon="inline-start" /> Edit</Button>}
        <MoreMenu canDelete={canDelete} offline={offline} policy={policy} onCopy={props.onCopy} onDelete={props.onDelete} />
      </div>
    </header>
    <PolicyStatusBar {...props} />
    <div className="policy-body">
      <section className="policy-text" aria-labelledby="policy-text-title">
        <h2 id="policy-text-title">Policy</h2>
        {policy.description ? <p className="policy-text-body">{policy.description}</p>
          : <p className="policy-text-empty">No summary yet.{canEdit && <> <Button type="button" variant="ghost" size="sm" disabled={offline} onClick={props.onEdit}>Add a summary</Button></>}</p>}
      </section>
      <aside className="policy-rail" aria-label="Policy details">
        <section className="policy-rail-group policy-details" aria-labelledby="policy-details-title">
          <h2 id="policy-details-title">Details</h2>
          <dl>
            <div><dt>When it applies <AppliesHelp /></dt><dd>{formatAppliesWhen(policy)}</dd></div>
            <div><dt>Created by</dt><dd>{policy.createdBy}</dd></div>
            <div><dt>Created</dt><dd><time dateTime={policy.createdAt}>{formatDay(policy.createdAt)}</time></dd></div>
            <div><dt>Last changed</dt><dd><time dateTime={policy.updatedAt}>{formatDay(policy.updatedAt)}</time></dd></div>
          </dl>
        </section>
        <section className="policy-rail-group policy-labels" aria-labelledby="policy-labels-title">
          <h2 id="policy-labels-title">Labels</h2>
          <Labels labels={policy.labels} canEdit={canEdit && !offline} onEdit={props.onEdit} />
        </section>
        <section className="policy-rail-group policy-related" aria-labelledby="policy-related-title">
          <h2 id="policy-related-title">Shares a label with</h2>
          {related.length ? <>
            <ul>{related.slice(0, 4).map((item) => <li key={item.id}>
              <Link to={withWorkspaceId(`/policies/${item.id}`, workspaceId)} title={item.name}><span>{item.name}</span><small className={`policy-dot status-${getPolicyLifecycle(item)}`}><i aria-hidden="true" />{policyLifecycleLabels[getPolicyLifecycle(item)]}</small></Link>
            </li>)}</ul>
            {related.length > 4 && <Link className="policy-related-all" to={withWorkspaceId(`/policies?label=${encodeURIComponent(firstShared)}`, workspaceId)}>See all policies labelled {firstShared}</Link>}
          </> : <p className="muted-copy">No other policy shares these labels.</p>}
        </section>
      </aside>
      <div className="policy-history-slot">{history}</div>
    </div>
  </div>
}

function Labels({ labels, canEdit, onEdit }: { labels: string[]; canEdit: boolean; onEdit: () => void }) {
  const [all, setAll] = useState(false)
  if (!labels.length) return <p className="muted-copy">No labels{canEdit && <> <Button type="button" variant="ghost" size="sm" onClick={onEdit}>Add labels</Button></>}</p>
  const shown = all ? labels : labels.slice(0, MAX_LABELS)
  return <div className="policy-label-list">{shown.map((label) => <PolicyLabelBadge label={label} key={label} />)}{labels.length > MAX_LABELS && !all && <Button type="button" variant="ghost" size="sm" onClick={() => setAll(true)}>Show {labels.length - MAX_LABELS} more</Button>}</div>
}

function AppliesHelp() {
  return <Popover>
    <PopoverTrigger openOnHover delay={150} className="policy-help" aria-label="What does When it applies mean?"><CircleHelp aria-hidden="true" /></PopoverTrigger>
    <PopoverContent className="policy-help-content" side="top" align="start">Choose whether this policy applies from the moment it’s published, or only between two dates. Before its start date it shows as Scheduled; after its end date it shows as Inactive.</PopoverContent>
  </Popover>
}

function MoreMenu({ policy, canDelete, offline, onCopy, onDelete }: { policy: Policy; canDelete: boolean; offline: boolean; onCopy: (kind: 'link' | 'id') => void; onDelete: () => void }) {
  const isPhone = useIsMobile()
  const [open, setOpen] = useState(false)
  const trigger = <Button variant="outline" size="icon" className="policy-more" aria-label="More actions" title="More actions" onClick={isPhone ? () => setOpen(true) : undefined}><Ellipsis /></Button>
  if (isPhone) return <>
    {trigger}
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" showCloseButton={false} className="policy-actions-sheet">
        <div className="policy-actions-handle" aria-hidden="true" />
        <SheetTitle className="policy-actions-title">More actions</SheetTitle>
        <SheetDescription className="sr-only">Actions for {policy.name}</SheetDescription>
        <div className="policy-actions-rows">
          <button type="button" className="policy-sheet-row" onClick={() => { setOpen(false); onCopy('link') }}><Link2 aria-hidden="true" />Copy link</button>
          <button type="button" className="policy-sheet-row" onClick={() => { setOpen(false); onCopy('id') }}><Fingerprint aria-hidden="true" />Copy policy ID</button>
          {canDelete && <button type="button" className="policy-sheet-row is-danger" disabled={offline} onClick={() => { setOpen(false); onDelete() }}><Trash2 aria-hidden="true" />Remove policy…</button>}
        </div>
      </SheetContent>
    </Sheet>
  </>
  return <DropdownMenu>
    <DropdownMenuTrigger render={trigger} />
    <DropdownMenuContent align="end">
      <DropdownMenuItem onClick={() => onCopy('link')}><Link2 aria-hidden="true" />Copy link</DropdownMenuItem>
      <DropdownMenuItem onClick={() => onCopy('id')}><Fingerprint aria-hidden="true" />Copy policy ID</DropdownMenuItem>
      {canDelete && <><DropdownMenuSeparator /><DropdownMenuItem className="text-destructive" disabled={offline} onClick={onDelete}><Trash2 aria-hidden="true" />Remove policy…</DropdownMenuItem></>}
    </DropdownMenuContent>
  </DropdownMenu>
}

export function PolicyStatusBar({ policy, view, offline, isStatusUpdating, isBusy, announcement, onEdit, onToggle, onPublish, onSubmit, onApprove, onReject, onRetrySettings }: PolicyStatusBarProps) {
  const { control } = view
  const disabled = offline || isBusy
  const saving = isStatusUpdating
  const title = saving ? (policy.status === 'active' ? 'Turning off…' : 'Turning on…') : view.title
  if (control.kind === 'loading') return <section className="policy-bar" id="policy-status" tabIndex={-1} aria-label="Approval status">
    <LoadingStatus className="policy-status-skeleton" label="Loading policy review setting"><Skeleton className="h-3.5 w-40" /><Skeleton className="h-3 w-full max-w-[420px]" /></LoadingStatus>
  </section>
  return <section className="policy-bar" id="policy-status" tabIndex={-1} aria-labelledby="policy-status-title" data-state={view.state}>
    <span className="sr-only" aria-live="polite" role="status">{announcement}</span>
    <div className="policy-status-copy" role={control.kind === 'retry' ? 'alert' : undefined}>
      <h2 id="policy-status-title" key={title}>{title}</h2>
      <p id="policy-status-description" key={view.description}>{view.description}</p>
      {view.note && <p className="policy-status-note"><b>{view.note.author}:</b> {view.note.text}</p>}
      {offline && <p className="policy-status-offline">You’re offline. Changes are paused until you reconnect.</p>}
    </div>
    <div className="policy-status-control">
      {control.kind === 'switch' && <Switch checked={saving ? policy.status !== 'active' : control.checked} disabled={disabled} aria-label="Applies to AI checks" aria-describedby="policy-status-description" onCheckedChange={onToggle} />}
      {control.kind === 'edit-dates' && <Button variant="outline" disabled={disabled} onClick={onEdit}>Edit dates</Button>}
      {control.kind === 'publish' && <Button className="primary-action" disabled={disabled} onClick={onPublish}><Upload data-icon="inline-start" /> Publish</Button>}
      {control.kind === 'submit' && <Button className="primary-action" disabled={disabled} onClick={onSubmit}><Send data-icon="inline-start" /> {control.label}</Button>}
      {control.kind === 'retry' && <Button variant="outline" onClick={onRetrySettings}>Try again</Button>}
      {control.kind === 'decide' && <div className="policy-status-buttons">
        <Button variant="outline" className="approval-reject" disabled={disabled} onClick={onReject}>Reject…</Button>
        <Button className="primary-action" disabled={disabled} aria-disabled={!control.canApprove || undefined} aria-describedby={control.canApprove ? undefined : 'policy-status-description'} onClick={control.canApprove ? onApprove : undefined}><Check data-icon="inline-start" /> Approve…</Button>
      </div>}
    </div>
  </section>
}

/** The same shapes as the loaded page, so nothing jumps when the data arrives. */
export function PolicyDetailSkeleton() {
  return <div className="policy-page" aria-busy="true">
    <LoadingStatus className="policy-page-skeleton" label="Loading policy">
      <div className="policy-head"><div className="policy-head-main"><Skeleton className="h-8 w-80 max-w-full" /><Skeleton className="mt-2 h-6 w-96 max-w-full" /></div><div className="policy-head-actions"><Skeleton className="h-9 w-[76px]" /><Skeleton className="size-9" /></div></div>
      <div className="policy-bar"><div className="policy-status-copy"><Skeleton className="h-5 w-40" /><Skeleton className="mt-0.5 h-5 w-[420px] max-w-full" /></div><Skeleton className="h-5 w-9 rounded-full" /></div>
      <div className="policy-body"><section className="policy-text"><Skeleton className="h-4 w-full max-w-[520px]" /><Skeleton className="mt-3 h-4 w-full max-w-[480px]" /><Skeleton className="mt-3 h-4 w-3/5" /></section>
        <div className="policy-rail"><Skeleton className="h-3 w-24" /><Skeleton className="mt-4 h-3 w-40" /><Skeleton className="mt-4 h-3 w-32" /></div>
        <div className="policy-history-slot">{[0, 1, 2].map((item) => <div key={item} className="policy-skeleton-row"><Skeleton className="size-6 rounded-full" /><div><Skeleton className="h-3.5 w-3/5" /><Skeleton className="mt-2 h-3 w-[30%]" /></div></div>)}</div></div>
    </LoadingStatus>
  </div>
}
